/** Native Satori media handling for the Weixin iLink adapter. */
import { randomBytes } from 'node:crypto';
import { h } from '@deepseek-ai/satori-element';
import { defineMode, ElementRegistry, PlatformError, } from '@deepseek-ai/cordis-plugin-im-core';
import { downloadItem, sendAttachment } from '../media.js';
import { splitText } from './text.js';
const MAX_MEDIA_BYTES = 16 * 1024 * 1024;
const MAX_STORED_BYTES = 32 * 1024 * 1024;
const STORED_TTL_MS = 10 * 60_000;
const RECEIVED_TTL_MS = 10 * 60_000;
const MAX_RECEIVED_BYTES = 32 * 1024 * 1024;
const uploaded = new Map();
let storedBytes = 0;
function mediaScope(auth, ownerId) {
    return `${auth.botId ?? 'weixin'}|${ownerId}`;
}
function pruneStored(now = Date.now()) {
    for (const [key, entry] of uploaded) {
        if (entry.expiresAt > now)
            continue;
        uploaded.delete(key);
        storedBytes -= entry.attachment.bytes.length;
    }
}
function source(src) {
    if (typeof src !== 'string' || !src)
        throw new PlatformError('invalid', 'Weixin media requires a non-empty src');
    return src;
}
function mediaMode() {
    const elements = new ElementRegistry()
        .register('text', el => el.attrs.content)
        .register('p', (el, ctx) => [...ctx.render(el.children), '\n'])
        .register('br', () => '\n')
        .register('a', (el, ctx) => {
        const label = ctx.text(el.children);
        return el.attrs.href && el.attrs.href !== label ? `${label} (${el.attrs.href})` : label;
    })
        .register('ul', (el, ctx) => [...ctx.render(el.children), '\n'])
        .register('ol', (el, ctx) => [...ctx.render(el.children), '\n'])
        .register('li', (el, ctx) => [`• ${renderedText(ctx.render(el.children))}\n`])
        .register('blockquote', (el, ctx) => [`> ${ctx.text(el.children)}\n`])
        .register('pre', (el, ctx) => [`${ctx.text(el.children)}\n`])
        .register('code', (el, ctx) => ctx.text(el.children))
        .register('table', (el, ctx) => [...ctx.render(el.children), '\n'])
        .register('tr', (el, ctx) => [`${renderedText(ctx.render(el.children))}\n`])
        .register('th', (el, ctx) => renderedText(ctx.render(el.children)))
        .register('td', (el, ctx) => renderedText(ctx.render(el.children)))
        .register('img', (el, ctx) => ({
        ref: ctx.resource('image', source(el.attrs.src)),
    }))
        .register('audio', (el, ctx) => ({
        ref: ctx.resource('audio', source(el.attrs.src), { name: el.attrs.name }),
    }))
        .register('video', (el, ctx) => ({
        ref: ctx.resource('video', source(el.attrs.src), { name: el.attrs.name }),
    }))
        .register('file', (el, ctx) => ({
        ref: ctx.resource('file', source(el.attrs.src), { name: el.attrs.name }),
    }))
        .fallback('a', el => el.children);
    return defineMode()({
        id: 'media',
        elements,
        limits: { 'limit.message.parts': 16 },
        assemble(nodes) {
            const drafts = [];
            let text = '';
            for (const node of nodes) {
                if (typeof node === 'string') {
                    text += node;
                    continue;
                }
                const parts = splitText(text.trim());
                for (const part of parts)
                    drafts.push({ text: part });
                drafts.push({ ref: node.ref });
                text = '';
            }
            if (text.trim())
                for (const part of splitText(text.trim()))
                    drafts.push({ text: part });
            return drafts.length ? drafts : [{ text: '' }];
        },
        serialize(prepared) {
            const draft = prepared.draft;
            if ('text' in draft)
                return { type: 'text', text: draft.text };
            const resource = prepared.resolved.get(draft.ref);
            if (!resource)
                throw new PlatformError('invalid', 'Weixin media was not prepared');
            const details = resource.extra;
            return {
                type: 'media', key: resource.key, kind: draft.ref.kind,
                name: details?.name ?? draft.ref.meta.name ?? 'attachment.bin',
                mime: details?.mime ?? draft.ref.meta.mime ?? 'application/octet-stream',
            };
        },
    });
}
export const weixinMediaMode = mediaMode();
function renderedText(nodes) {
    return nodes.map(node => typeof node === 'string' ? node : node.ref.meta.name ?? '[media]').join('');
}
/** Prepare a media resource using DSH's bounded fetch bridge, then stage its bytes for sendPayload. */
export async function uploadWeixinMedia(auth, ownerId, ref, scope, ctx) {
    if (scope !== ownerId || ctx.target.chat.type !== 'direct' || ctx.target.chat.id !== ownerId) {
        throw new PlatformError('permission', 'Weixin adapter only uploads media for the configured owner');
    }
    if (!auth.token)
        throw new PlatformError('invalid', 'Weixin credentials are unavailable');
    if (!ref.src.startsWith('data:'))
        throw new PlatformError('invalid', 'Weixin media src must be a data URL');
    const signal = ctx.signal;
    const result = await ctx.fetch(ref.src, signal);
    if (result.data.byteLength < 1 || result.data.byteLength > MAX_MEDIA_BYTES) {
        throw new PlatformError('invalid', 'Weixin media must be between 1 byte and 16 MiB');
    }
    const name = ref.meta.name ?? result.name ?? defaultName(ref.kind, result.mime ?? ref.meta.mime);
    const mime = ref.meta.mime ?? result.mime ?? mimeFromName(name);
    const key = `wx-media:${randomBytes(18).toString('base64url')}`;
    pruneStored();
    while (storedBytes + result.data.byteLength > MAX_STORED_BYTES && uploaded.size) {
        const oldest = uploaded.entries().next().value;
        if (!oldest)
            break;
        uploaded.delete(oldest[0]);
        storedBytes -= oldest[1].attachment.bytes.length;
    }
    const attachment = { bytes: Buffer.from(result.data), name, mime };
    uploaded.set(key, { scope: mediaScope(auth, ownerId), attachment, expiresAt: Date.now() + STORED_TTL_MS });
    storedBytes += attachment.bytes.length;
    return { key, expiresAt: Date.now() + STORED_TTL_MS, extra: { name, mime } };
}
/** Send a resolved media payload; media bytes are staged only by uploadWeixinMedia. */
export async function sendWeixinMediaPayload(auth, ownerId, target, payload, signal, authorizeSend) {
    if (payload.type === 'text')
        throw new TypeError('Expected a media payload');
    pruneStored();
    const entry = uploaded.get(payload.key);
    if (!entry || entry.scope !== mediaScope(auth, ownerId) || target.to !== ownerId) {
        throw new PlatformError('retryable', 'Prepared Weixin media expired; retry the message');
    }
    return sendAttachment(auth, target, {
        ...entry.attachment,
        name: payload.name,
        mime: payload.mime,
    }, signal, authorizeSend);
}
function defaultName(kind, mime) {
    const ext = mime?.split('/')[1]?.replace(/[^a-z0-9.+-]/giu, '');
    if (kind === 'image')
        return `image.${ext || 'jpg'}`;
    if (kind === 'audio')
        return `audio.${ext || 'silk'}`;
    if (kind === 'video')
        return `video.${ext || 'mp4'}`;
    return `attachment.${ext || 'bin'}`;
}
function mimeFromName(name) {
    const extension = name.toLowerCase().split('.').pop();
    const types = {
        png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
        mp4: 'video/mp4', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', silk: 'audio/silk',
        ogg: 'audio/ogg', pdf: 'application/pdf', txt: 'text/plain', json: 'application/json',
    };
    return types[extension ?? ''] ?? 'application/octet-stream';
}
/** Create a bot-scoped inbound media receiver with bounded quote reuse and CDN timeouts. */
export function createMediaReceiver(options = {}) {
    const received = new Map();
    let receivedBytes = 0;
    const prune = (now) => {
        for (const [id, entry] of received) {
            if (entry.expiresAt > now)
                continue;
            received.delete(id);
            receivedBytes -= entry.size;
        }
    };
    return (message, signal) => inboundMediaElementsWith(message, signal, {
        timeoutMs: Number.isFinite(options.timeoutMs) ? Math.max(0, options.timeoutMs) : 0,
        idleTimeoutMs: Number.isFinite(options.idleTimeoutMs) ? Math.max(0, options.idleTimeoutMs) : 30_000,
        received,
        prune,
        add(bytes) {
            const id = message.message_id == null ? '' : String(message.message_id);
            if (!id || !bytes.length)
                return;
            prune(Date.now());
            const entry = {
                attachments: bytes,
                size: bytes.reduce((sum, attachment) => sum + attachment.bytes.length, 0),
                expiresAt: Date.now() + RECEIVED_TTL_MS,
            };
            if (entry.size > MAX_RECEIVED_BYTES)
                return;
            const existing = received.get(id);
            if (existing)
                receivedBytes -= existing.size;
            received.delete(id);
            while (receivedBytes + entry.size > MAX_RECEIVED_BYTES && received.size) {
                const oldest = received.entries().next().value;
                if (!oldest)
                    break;
                received.delete(oldest[0]);
                receivedBytes -= oldest[1].size;
            }
            received.set(id, entry);
            receivedBytes += entry.size;
        },
    });
}
/** Download inbound iLink media and return native Satori media elements using inline data URLs. */
export async function inboundMediaElements(message, signal) {
    return inboundMediaElementsWith(message, signal, {
        timeoutMs: 0,
        idleTimeoutMs: 30_000,
        received: new Map(),
        prune() { },
        add() { },
    });
}
async function inboundMediaElementsWith(message, signal, state) {
    const elements = [];
    let budget = MAX_MEDIA_BYTES;
    const items = message.item_list ?? [];
    const quote = items.find(i => i.ref_msg)?.ref_msg;
    const quoted = quote?.message_item && isMediaItem(quote.message_item) ? quote.message_item : undefined;
    const hasMedia = items.some(isMediaItem);
    const quoteId = quote?.svr_id || quoted?.msg_id;
    state.prune(Date.now());
    const cachedQuote = !hasMedia && quoteId ? state.received.get(String(quoteId)) : undefined;
    const targets = !hasMedia && quoted && !cachedQuote ? [...items, quoted] : items;
    const collected = [];
    for (const item of targets) {
        if (item.text_item?.text) {
            for (const part of splitText(item.text_item.text))
                elements.push(h.text(part));
            continue;
        }
        if (!isMediaItem(item))
            continue;
        try {
            const downloaded = await downloadItem(item, signal, budget, {
                timeoutMs: state.timeoutMs,
                idleTimeoutMs: state.idleTimeoutMs,
            });
            budget -= downloaded.bytes.length;
            const decoded = item.type === 3 && downloaded.mime === 'audio/silk'
                ? await silkToWav(downloaded.bytes)
                : undefined;
            const bytes = decoded && decoded.length <= budget ? decoded : downloaded.bytes;
            const mime = bytes === decoded ? 'audio/wav' : downloaded.mime;
            if (bytes === decoded)
                budget -= decoded.length;
            const name = bytes === decoded ? 'voice.wav' : downloaded.name;
            const src = `data:${mime};base64,${bytes.toString('base64')}`;
            elements.push(mediaElement(item, src, name, mime));
            if (item !== quoted)
                collected.push({ item, bytes: Buffer.from(bytes), name, mime });
            if (item.voice_item?.text)
                elements.push(h.text(item.voice_item.text));
        }
        catch {
            signal.throwIfAborted();
            elements.push(h.text(fallbackLabel(item)));
        }
    }
    if (cachedQuote && !hasMedia) {
        for (const attachment of cachedQuote.attachments) {
            if (attachment.bytes.length > budget) {
                elements.push(h.text(fallbackLabel(attachment.item)));
                continue;
            }
            budget -= attachment.bytes.length;
            const src = `data:${attachment.mime};base64,${attachment.bytes.toString('base64')}`;
            elements.push(mediaElement(attachment.item, src, attachment.name, attachment.mime));
            if (attachment.item.voice_item?.text)
                elements.push(h.text(attachment.item.voice_item.text));
        }
    }
    state.add(collected);
    if (!elements.length)
        elements.push(h.text('[不支持的消息类型]'));
    return elements;
}
function pcmBytesToWav(pcm, sampleRate) {
    const totalSize = 44 + pcm.byteLength;
    const wav = Buffer.allocUnsafe(totalSize);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(totalSize - 8, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(sampleRate, 24);
    wav.writeUInt32LE(sampleRate * 2, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(pcm.byteLength, 40);
    Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).copy(wav, 44);
    return wav;
}
async function silkToWav(bytes) {
    try {
        const { decode } = await import('silk-wasm');
        const result = await decode(bytes, 24_000);
        if (!result.data.byteLength || result.data.byteLength + 44 > MAX_MEDIA_BYTES)
            return undefined;
        return pcmBytesToWav(result.data, 24_000);
    }
    catch {
        return undefined;
    }
}
function isMediaItem(item) {
    return item.type === 2 || item.type === 3 || item.type === 4 || item.type === 5;
}
function mediaElement(item, src, name, _mime) {
    if (item.type === 2)
        return h('img', { src, alt: name });
    if (item.type === 3)
        return h('audio', { src, name });
    if (item.type === 5)
        return h('video', { src, name });
    return h('file', { src, name });
}
function fallbackLabel(item) {
    if (item.type === 2)
        return '[图片下载失败]';
    if (item.type === 3)
        return item.voice_item?.text || '[语音下载失败]';
    if (item.type === 4)
        return `[文件: ${item.file_item?.file_name || 'attachment'}]`;
    if (item.type === 5)
        return '[视频下载失败]';
    return '[不支持的消息类型]';
}
