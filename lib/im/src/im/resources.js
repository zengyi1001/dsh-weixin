import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { h } from '@deepseek-ai/cordis-plugin-im-core';
const RESOURCE_TTL_MS = 60 * 60_000;
const MAX_RESOURCE_BYTES = 16 * 1024 * 1024;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 256;
const ID_PATTERN = /^[a-f0-9]{32}$/u;
const MEDIA_TAGS = new Set(['img', 'audio', 'video', 'file']);
const FALLBACK_LABELS = {
    img: '[图片不可用]', audio: '[音频不可用]', video: '[视频不可用]', file: '[文件不可用]',
};
function parseDataUrl(src) {
    if (src.length > MAX_RESOURCE_BYTES * 1.5 + 4096)
        return undefined;
    const match = /^data:([^;,\s]+)?((?:;[^,]*)?),(.*)$/isu.exec(src);
    if (!match)
        return undefined;
    const metadata = match[2] ?? '';
    let data;
    try {
        if (/;base64(?:;|$)/iu.test(metadata)) {
            if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(match[3]))
                return undefined;
            data = Buffer.from(match[3], 'base64');
        }
        else {
            data = Buffer.from(decodeURIComponent(match[3]), 'utf8');
        }
    }
    catch {
        return undefined;
    }
    if (!data.length || data.length > MAX_RESOURCE_BYTES)
        return undefined;
    const mime = (match[1] || 'text/plain').toLowerCase();
    if (!/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/u.test(mime))
        return undefined;
    return { data, mime };
}
/** Keep large inline media out of IM's bounded message records by serving it from a bot-scoped internal route. */
export function installResources(bot, dir, journal) {
    const entries = new Map();
    let cachedBytes = 0;
    for (const entry of journal?.resources() ?? []) {
        if (!ID_PATTERN.test(entry.id))
            continue;
        entries.set(entry.id, { ...entry, file: join(dir, entry.id + '.bin') });
        cachedBytes += entry.size;
    }
    let putChain = Promise.resolve();
    let disposed = false;
    const activeReads = new Map();
    const pendingDelete = new Set();
    const route = bot.defineInternalRoute('/resources/:id', async (request) => {
        if (!ID_PATTERN.test(request.params.id))
            return new Response('Not found', { status: 404 });
        const entry = entries.get(request.params.id);
        if (disposed || !entry || entry.expiresAt <= Date.now())
            return new Response('Not found', { status: 404 });
        try {
            activeReads.set(entry.id, (activeReads.get(entry.id) ?? 0) + 1);
            const body = await readFile(entry.file);
            if (disposed || (!entries.has(entry.id) && !pendingDelete.has(entry.id)))
                return new Response('Not found', { status: 404 });
            return new Response(body, {
                headers: {
                    'Content-Type': entry.mime,
                    'Content-Length': String(body.byteLength),
                    'Cache-Control': 'private, max-age=300',
                    'X-Content-Type-Options': 'nosniff',
                },
            });
        }
        catch {
            return new Response('Not found', { status: 404 });
        }
        finally {
            const count = (activeReads.get(entry.id) ?? 1) - 1;
            if (count > 0)
                activeReads.set(entry.id, count);
            else {
                activeReads.delete(entry.id);
                if (pendingDelete.delete(entry.id))
                    await unlink(entry.file).catch(() => { });
            }
        }
    });
    const ensureDir = async () => {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await chmod(dir, 0o700);
    };
    const retire = async (entry) => {
        if ((activeReads.get(entry.id) ?? 0) > 0) {
            pendingDelete.add(entry.id);
            return;
        }
        await unlink(entry.file).catch(() => { });
    };
    const prune = async () => {
        if (disposed)
            return;
        const now = Date.now();
        for (const [id, entry] of entries) {
            if (entry.expiresAt <= now) {
                if (disposed)
                    return;
                journal?.removeResource(id);
                entries.delete(id);
                cachedBytes -= entry.size;
                await retire(entry);
            }
        }
    };
    const store = async (data, mime) => {
        await ensureDir();
        await prune();
        if (disposed)
            return undefined;
        const digest = createHash('sha256').update(data).digest('hex');
        const cached = [...entries.values()].find(entry => entry.digest === digest && entry.mime === mime && entry.expiresAt > Date.now());
        if (cached)
            return cached;
        if (cachedBytes + data.byteLength > MAX_CACHE_BYTES || entries.size >= MAX_CACHE_ENTRIES)
            return undefined;
        const id = randomBytes(16).toString('hex');
        const file = join(dir, `${id}.bin`);
        await writeFile(file, data, { flag: 'wx', mode: 0o600 });
        if (disposed) {
            await unlink(file).catch(() => { });
            return undefined;
        }
        const entry = { id, file, size: data.byteLength, mime, expiresAt: Date.now() + RESOURCE_TTL_MS, digest };
        try {
            journal?.storeResource(entry);
        }
        catch (error) {
            await unlink(file).catch(() => { });
            throw error;
        }
        entries.set(id, entry);
        cachedBytes += entry.size;
        return entry;
    };
    const put = (data, mime) => {
        const pending = putChain.then(() => store(data, mime));
        putChain = pending.then(() => { }, () => { });
        return pending;
    };
    const rewrite = async (element) => {
        const attrs = { ...element.attrs };
        if (MEDIA_TAGS.has(element.type)) {
            const sourceAttrs = element.type === 'video' ? ['src', 'poster'] : ['src'];
            for (const key of sourceAttrs) {
                const source = attrs[key];
                if (typeof source !== 'string' || !source.startsWith('data:'))
                    continue;
                const parsed = parseDataUrl(source);
                try {
                    const entry = parsed && await put(parsed.data, parsed.mime);
                    if (entry)
                        attrs[key] = bot.getInternalUrl(`/resources/${entry.id}`);
                    else if (key === 'src')
                        return h('text', { content: FALLBACK_LABELS[element.type] });
                    else
                        delete attrs[key];
                }
                catch {
                    if (key === 'src')
                        return h('text', { content: FALLBACK_LABELS[element.type] });
                    delete attrs[key];
                }
            }
        }
        const children = await Promise.all(element.children.map(rewrite));
        return h(element.type, attrs, ...children);
    };
    const cleanup = setInterval(() => {
        putChain = putChain.then(prune).catch(() => { });
    }, 60_000);
    cleanup.unref();
    const rewriteElements = Object.assign(async (elements) => {
        if (disposed)
            return elements;
        return Promise.all(elements.map(rewrite));
    }, {
        dispose: () => {
            if (disposed)
                return;
            disposed = true;
            clearInterval(cleanup);
            if (!journal)
                for (const entry of entries.values())
                    void retire(entry);
            entries.clear();
            cachedBytes = 0;
            route();
        },
    });
    return rewriteElements;
}
