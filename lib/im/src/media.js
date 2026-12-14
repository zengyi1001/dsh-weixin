import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mediaRpc } from './ilink.js';
const DEFAULT_CDN = 'https://novac2c.cdn.weixin.qq.com/c2c';
const MAX_MEDIA_BYTES = 16 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 60_000;
function trustedUrl(value) {
    const url = new URL(value);
    if (url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.port ||
        !(url.hostname === 'weixin.qq.com' || url.hostname.endsWith('.weixin.qq.com'))) {
        throw new Error('Untrusted Weixin media URL');
    }
    return url;
}
function mediaUrl(ref) {
    if (ref.full_url)
        return trustedUrl(ref.full_url);
    if (!ref.encrypt_query_param)
        throw new Error('Weixin media URL is missing');
    const url = new URL('/c2c/download', DEFAULT_CDN);
    url.searchParams.set('encrypted_query_param', ref.encrypt_query_param);
    return url;
}
function decodeKey(value) {
    const decoded = Buffer.from(value, 'base64');
    if (decoded.length === 16)
        return decoded;
    const text = decoded.toString('ascii');
    if (decoded.length === 32 && /^[\da-f]{32}$/iu.test(text))
        return Buffer.from(text, 'hex');
    if (/^[\da-f]{32}$/iu.test(value))
        return Buffer.from(value, 'hex');
    throw new Error('Invalid Weixin media encryption key');
}
function parseMediaType(item) {
    switch (item.type) {
        case 2: {
            const image = item.image_item;
            if (!image?.media)
                throw new Error('Image media reference is missing');
            return {
                type: 2,
                ref: image.media,
                name: 'image',
                mime: 'image/jpeg',
                key: image.aeskey ?? image.media.aes_key,
            };
        }
        case 3: {
            const voice = item.voice_item;
            if (!voice?.media)
                throw new Error('Voice media reference is missing');
            const codecs = {
                1: { mime: 'application/octet-stream', name: 'voice.pcm' },
                2: { mime: 'application/octet-stream', name: 'voice.adpcm' },
                4: { mime: 'audio/speex', name: 'voice.spx' },
                5: { mime: 'audio/amr', name: 'voice.amr' },
                6: { mime: 'audio/silk', name: 'voice.silk' },
                7: { mime: 'audio/mpeg', name: 'voice.mp3' },
                8: { mime: 'audio/ogg', name: 'voice.ogg' },
            };
            const codec = codecs[voice.encode_type ?? 0] ?? { mime: 'application/octet-stream', name: 'voice.bin' };
            return { type: 3, ref: voice.media, ...codec, key: voice.media.aes_key };
        }
        case 4: {
            const file = item.file_item;
            if (!file?.media)
                throw new Error('File media reference is missing');
            const name = safeName(file.file_name || 'attachment.bin');
            return { type: 4, ref: file.media, name, mime: mimeFromName(name), key: file.media.aes_key };
        }
        case 5: {
            const video = item.video_item;
            if (!video?.media)
                throw new Error('Video media reference is missing');
            return { type: 5, ref: video.media, name: 'video.mp4', mime: 'video/mp4', key: video.media.aes_key };
        }
        default:
            throw new Error('Unsupported Weixin message item');
    }
}
function safeName(name) {
    const leaf = name
        .replaceAll('\\', '/')
        .split('/')
        .pop()
        ?.replace(/[\0-\x1f\x7f]/gu, '')
        .trim();
    return (leaf && leaf !== '.' && leaf !== '..' ? leaf : 'attachment.bin').slice(0, 240);
}
function mimeFromName(name) {
    const ext = name.toLowerCase().split('.').pop();
    const map = {
        png: 'image/png',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        gif: 'image/gif',
        webp: 'image/webp',
        mp4: 'video/mp4',
        mov: 'video/quicktime',
        mp3: 'audio/mpeg',
        wav: 'audio/wav',
        silk: 'audio/silk',
        ogg: 'audio/ogg',
        pdf: 'application/pdf',
        txt: 'text/plain',
        json: 'application/json',
    };
    return map[ext ?? ''] ?? 'application/octet-stream';
}
async function fetchBounded(url, signal, limit, timeouts = {}) {
    signal.throwIfAborted();
    const totalTimeoutMs = timeouts.timeoutMs ?? 0;
    const idleTimeoutMs = timeouts.idleTimeoutMs ?? 30_000;
    const timeoutController = new AbortController();
    let totalTimer;
    let idleTimer;
    const resetIdle = () => {
        if (!idleTimeoutMs)
            return;
        if (idleTimer)
            clearTimeout(idleTimer);
        idleTimer = setTimeout(() => timeoutController.abort(new Error('Weixin media idle timeout')), idleTimeoutMs);
    };
    if (totalTimeoutMs > 0) {
        totalTimer = setTimeout(() => timeoutController.abort(new Error('Weixin media download timeout')), totalTimeoutMs);
    }
    resetIdle();
    const requestSignal = AbortSignal.any([signal, timeoutController.signal]);
    try {
        const response = await fetch(url, {
            signal: requestSignal,
            redirect: 'error',
        });
        resetIdle();
        if (!response.ok) {
            await response.body?.cancel().catch(() => { });
            throw new Error(`Weixin media request failed: HTTP ${response.status}`);
        }
        const declared = Number(response.headers.get('content-length'));
        if (Number.isFinite(declared) && declared > limit) {
            await response.body?.cancel().catch(() => { });
            throw new Error('Weixin media exceeds the download limit');
        }
        const chunks = [];
        let length = 0;
        if (response.body) {
            const reader = response.body.getReader();
            const abort = () => {
                void reader.cancel(requestSignal.reason).catch(() => { });
            };
            requestSignal.addEventListener('abort', abort, { once: true });
            try {
                for (;;) {
                    requestSignal.throwIfAborted();
                    const { done, value } = await reader.read();
                    requestSignal.throwIfAborted();
                    if (done)
                        break;
                    if (value.byteLength)
                        resetIdle();
                    length += value.byteLength;
                    if (length > limit)
                        throw new Error('Weixin media exceeds the download limit');
                    chunks.push(Buffer.from(value));
                }
            }
            finally {
                requestSignal.removeEventListener('abort', abort);
                await reader.cancel().catch(() => { });
                reader.releaseLock();
            }
        }
        const mime = response.headers.get('content-type')?.split(';', 1)[0]?.trim();
        return { bytes: Buffer.concat(chunks, length), mime: mime || 'application/octet-stream' };
    }
    catch (error) {
        if (timeoutController.signal.aborted && !signal.aborted)
            throw timeoutController.signal.reason;
        throw error;
    }
    finally {
        if (totalTimer)
            clearTimeout(totalTimer);
        if (idleTimer)
            clearTimeout(idleTimer);
    }
}
function decrypt(ciphertext, key) {
    if (ciphertext.length === 0 || ciphertext.length % 16 !== 0)
        throw new Error('Invalid encrypted Weixin media length');
    const decipher = createDecipheriv('aes-128-ecb', key, null);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}
function encrypt(plaintext, key) {
    const cipher = createCipheriv('aes-128-ecb', key, null);
    return Buffer.concat([cipher.update(plaintext), cipher.final()]);
}
export async function downloadItem(item, signal, budget = MAX_MEDIA_BYTES, timeouts = {}) {
    const media = parseMediaType(item);
    if (media.type !== 2 && !media.key)
        throw new Error('Weixin media encryption key is missing');
    const limit = Math.min(budget, MAX_MEDIA_BYTES);
    if (limit < 1)
        throw new Error('Weixin message exceeds the download budget');
    const downloaded = await fetchBounded(mediaUrl(media.ref), signal, limit + (media.key ? 16 : 0), timeouts);
    const bytes = media.key ? decrypt(downloaded.bytes, decodeKey(media.key)) : downloaded.bytes;
    if (bytes.length > limit)
        throw new Error('Weixin media exceeds the download limit');
    if (media.type === 2) {
        const image = detectImage(bytes);
        if (image)
            return { bytes, name: `image.${image.extension}`, mime: image.mime };
        return { bytes, name: 'image.bin', mime: 'application/octet-stream' };
    }
    const remoteMime = downloaded.mime.toLowerCase();
    const mime = media.mime === 'application/octet-stream' ||
        (media.mime.startsWith('image/') && remoteMime.startsWith('image/')) ||
        (media.mime.startsWith('video/') && remoteMime.startsWith('video/'))
        ? downloaded.mime
        : media.mime;
    return { bytes, name: media.name, mime };
}
function detectImage(bytes) {
    if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
        return { extension: 'png', mime: 'image/png' };
    if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')))
        return { extension: 'jpg', mime: 'image/jpeg' };
    if (/^GIF8[79]a$/u.test(bytes.toString('ascii', 0, 6)))
        return { extension: 'gif', mime: 'image/gif' };
    if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')
        return { extension: 'webp', mime: 'image/webp' };
    return undefined;
}
function mediaTypeFor(attachment) {
    const mime = attachment.mime.toLowerCase();
    if (mime.startsWith('image/'))
        return { itemType: 2, mediaType: 1 };
    if (mime.startsWith('video/'))
        return { itemType: 5, mediaType: 2 };
    if (mime === 'audio/silk')
        return { itemType: 3, mediaType: 4 };
    return { itemType: 4, mediaType: 3 };
}
export async function sendAttachment(auth, target, attachment, signal, authorizeSend) {
    const dest = target;
    if (!dest.to)
        throw new Error('Weixin recipient is required');
    if (attachment.bytes.length === 0 || attachment.bytes.length > MAX_MEDIA_BYTES)
        throw new Error('Attachment must be between 1 byte and 16 MiB');
    signal.throwIfAborted();
    const selected = mediaTypeFor(attachment);
    const filekey = randomBytes(16).toString('hex');
    const clientId = dest.clientId || `dsh-${randomBytes(16).toString('hex')}`;
    const aesKey = randomBytes(16);
    const encrypted = encrypt(attachment.bytes, aesKey);
    const rawfilemd5 = createHash('md5').update(attachment.bytes).digest('hex');
    const upload = await botRpc(auth, 'getuploadurl', {
        filekey,
        media_type: selected.mediaType,
        to_user_id: dest.to,
        rawsize: attachment.bytes.length,
        rawfilemd5,
        filesize: encrypted.length,
        no_need_thumb: true,
        aeskey: aesKey.toString('hex'),
    }, signal);
    const uploadUrl = upload.upload_full_url
        ? trustedUrl(upload.upload_full_url)
        : upload.upload_param
            ? new URL(`/c2c/upload?encrypted_query_param=${encodeURIComponent(upload.upload_param)}&filekey=${encodeURIComponent(filekey)}`, DEFAULT_CDN)
            : undefined;
    if (!uploadUrl)
        throw new Error('Weixin did not return a media upload URL');
    let encryptedParam = null;
    let lastError;
    for (let attempt = 0; attempt < 3 && !encryptedParam; attempt++) {
        signal.throwIfAborted();
        try {
            const response = await fetch(uploadUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/octet-stream' },
                body: new Uint8Array(encrypted),
                signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
                redirect: 'error',
            });
            await response.body?.cancel().catch(() => { });
            if (response.status >= 400 && response.status < 500)
                throw new Error(`Weixin CDN upload rejected: HTTP ${response.status}`);
            if (response.status !== 200)
                throw new Error(`Weixin CDN upload failed: HTTP ${response.status}`);
            encryptedParam = response.headers.get('x-encrypted-param');
            if (!encryptedParam)
                throw new Error('Weixin CDN upload omitted x-encrypted-param');
        }
        catch (error) {
            lastError = error;
            if (error instanceof Error && error.message.includes('rejected'))
                throw error;
        }
    }
    if (!encryptedParam)
        throw lastError instanceof Error ? lastError : new Error('Weixin CDN upload failed');
    const common = {
        encrypt_query_param: encryptedParam,
        aes_key: Buffer.from(aesKey.toString('hex')).toString('base64'),
        encrypt_type: 1,
    };
    let mediaItem;
    if (selected.itemType === 2)
        mediaItem = {
            type: 2,
            image_item: { media: common, aeskey: aesKey.toString('hex'), mid_size: encrypted.length },
        };
    else if (selected.itemType === 5)
        mediaItem = { type: 5, video_item: { media: common, video_size: encrypted.length } };
    else if (selected.itemType === 3)
        mediaItem = { type: 3, voice_item: { media: common, encode_type: 6 } };
    else
        mediaItem = {
            type: 4,
            file_item: { media: common, file_name: safeName(attachment.name), len: String(attachment.bytes.length) },
        };
    signal.throwIfAborted();
    authorizeSend?.();
    const result = await botRpc(auth, 'sendmessage', {
        msg: {
            from_user_id: '',
            to_user_id: dest.to,
            client_id: clientId,
            message_type: 2,
            message_state: 2,
            ...(dest.contextToken ? { context_token: dest.contextToken } : {}),
            ...(dest.runId ? { run_id: dest.runId } : {}),
            item_list: [mediaItem],
        },
    }, signal);
    return (typeof result.message_id === 'string' && result.message_id.length > 0) ||
        (typeof result.message_id === 'number' && Number.isFinite(result.message_id))
        ? String(result.message_id)
        : clientId;
}
const botRpc = mediaRpc;
