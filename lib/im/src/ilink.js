import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
const API = 'https://ilinkai.weixin.qq.com';
// iLink encodes 0x00MMNNPP as a decimal string (3.0.0 => 196608).
const APP_HEADERS = { 'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': String(0x00030000) };
const CHANNEL_VERSION = '3.0.0/dsh-weixin-0.3.0';
export class ExpiredCredentialError extends Error {
}
function serviceOrigin(value) {
    const url = new URL(value.includes('://') ? value : `https://${value}`);
    const trustedHost = url.hostname === 'weixin.qq.com' || url.hostname.endsWith('.weixin.qq.com');
    if (!trustedHost || url.protocol !== 'https:' || url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
        throw new Error('Invalid Weixin service address');
    }
    return url.origin;
}
function jsonHeaders(token) {
    return {
        ...APP_HEADERS,
        'Content-Type': 'application/json',
        AuthorizationType: 'ilink_bot_token',
        'X-WECHAT-UIN': Buffer.from(String(randomBytes(4).readUInt32BE())).toString('base64'),
        ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
    };
}
async function readJson(endpoint, url, init, http) {
    // Cordis logs full URLs at debug level. Never pass QR codes or verification digits to its URL logger.
    const response = http && !url.search
        ? await http(url, { method: init.method, data: init.body, headers: init.headers,
            signal: init.signal ?? undefined, redirect: 'error' })
        : await fetch(url, { ...init, redirect: 'error' });
    if (!response.ok) {
        if (response.status === 401 && new Headers(init.headers).has('Authorization'))
            throw new ExpiredCredentialError();
        throw new Error(`iLink ${endpoint}: HTTP ${response.status}`);
    }
    const body = await response.text();
    if (!body.trim() && endpoint === 'sendmessage')
        throw new Error('iLink sendmessage: empty response body');
    if (!body.trim() && endpoint === 'sendtyping')
        return {};
    const result = JSON.parse(body, (key, value, context) => {
        // Legacy iLink responses can encode 64-bit message IDs as JSON numbers.
        if (['message_id', 'svr_id', 'msg_id'].includes(key) && typeof value === 'number' && context && /^\d+$/u.test(context.source)) {
            return context.source;
        }
        return value;
    });
    if (result.ret === -14 || result.errcode === -14)
        throw new ExpiredCredentialError();
    if ((result.ret ?? 0) !== 0 || (result.errcode ?? 0) !== 0) {
        throw new Error(`iLink ${endpoint}: ${result.ret ?? 0}/${result.errcode ?? 0}`);
    }
    return result;
}
export async function bind(callbacks, signal, verifyPin = false) {
    const lifetime = AbortSignal.any([signal, AbortSignal.timeout(5 * 60_000)]);
    return scan(callbacks, lifetime, 3, verifyPin);
}
async function scan(callbacks, lifetime, remaining, verifyPin) {
    lifetime.throwIfAborted();
    const qrUrl = new URL('/ilink/bot/get_bot_qrcode?bot_type=3', API);
    const qr = await readJson('get_bot_qrcode', qrUrl, {
        method: 'POST',
        signal: AbortSignal.any([lifetime, AbortSignal.timeout(15_000)]),
        headers: jsonHeaders(),
        body: JSON.stringify({
            local_token_list: [],
            ...(verifyPin ? { bot_spam_business_data: Buffer.from(JSON.stringify({ verify_pin: 1 }), 'utf8').toString('base64') } : {}),
        }),
    }, callbacks.http).catch(() => {
        lifetime.throwIfAborted();
        throw new Error('获取微信二维码失败，请稍后重试。');
    });
    if (!qr.qrcode || !qr.qrcode_img_content)
        throw new Error('微信返回的二维码无效，请重试。');
    await callbacks.showQr(qr.qrcode_img_content);
    let origin = API;
    let code;
    for (;;) {
        const url = new URL('/ilink/bot/get_qrcode_status', origin);
        url.searchParams.set('qrcode', qr.qrcode);
        if (code)
            url.searchParams.set('verify_code', code);
        let result;
        try {
            result = await readJson('get_qrcode_status', url, {
                signal: AbortSignal.any([lifetime, AbortSignal.timeout(35_000)]), headers: APP_HEADERS,
            }, callbacks.http);
        }
        catch {
            lifetime.throwIfAborted();
            await sleep(1000, undefined, { signal: lifetime });
            continue;
        }
        switch (result.status) {
            case 'scaned_but_redirect':
                if (result.redirect_host)
                    origin = serviceOrigin(result.redirect_host);
                callbacks.scanned();
                break;
            case 'scaned':
                code = undefined;
                callbacks.scanned();
                break;
            case 'need_verifycode':
            case 'confirmed_but_need_verifycode':
                code = await callbacks.verify(lifetime);
                callbacks.scanned();
                break;
            case 'confirmed':
                if (!result.bot_token)
                    throw new Error('微信未返回绑定凭据，请重新连接。');
                return {
                    token: result.bot_token,
                    ...(result.ilink_bot_id ? { botId: result.ilink_bot_id } : {}),
                    ...(result.ilink_user_id ? { ownerId: result.ilink_user_id } : {}),
                    baseUrl: serviceOrigin(result.baseurl || origin),
                };
            case 'binded_redirect':
                throw new Error('微信未签发新凭据。请在微信中解除旧连接后重试。');
            case 'expired':
                if (remaining > 0)
                    return scan(callbacks, lifetime, remaining - 1, verifyPin);
                throw new Error('二维码已过期，请重新生成。');
            case 'verify_code_blocked':
                if (remaining > 0)
                    return scan(callbacks, lifetime, remaining - 1, verifyPin);
                throw new Error('验证码尝试次数过多，请重新扫码。');
            default:
                await sleep(500, undefined, { signal: lifetime });
        }
    }
}
async function botRpc(auth, endpoint, payload, timeout, signal) {
    const url = new URL(`/ilink/bot/${endpoint}`, serviceOrigin(auth.baseUrl || API));
    return readJson(endpoint, url, {
        method: 'POST',
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
        headers: jsonHeaders(auth.token),
        body: JSON.stringify({
            ...payload,
            base_info: { channel_version: CHANNEL_VERSION, bot_agent: `DSH-Weixin/${CHANNEL_VERSION}` },
        }),
    }, auth.http);
}
export async function notifyLifecycle(auth, running, signal) {
    await botRpc(auth, running ? 'msg/notifystart' : 'msg/notifystop', {}, 2500, signal);
}
export function mediaRpc(auth, endpoint, payload, signal) {
    return botRpc(auth, endpoint, payload, 60_000, signal);
}
export function getUpdates(auth, cursor, timeout, signal) {
    return botRpc(auth, 'getupdates', { get_updates_buf: cursor }, timeout, signal);
}
export async function typingTicket(auth, to, contextToken, signal) {
    const result = await botRpc(auth, 'getconfig', { ilink_user_id: to, context_token: contextToken }, 8000, signal);
    return result.typing_ticket;
}
export async function sendTyping(auth, to, ticket, active, signal) {
    await botRpc(auth, 'sendtyping', { ilink_user_id: to, typing_ticket: ticket, status: active ? 1 : 2 }, 8000, signal);
}
export async function sendText(auth, to, text, contextToken, signal, options = {}) {
    const clientId = options.clientId ?? `dsh-${randomUUID()}`;
    const result = await botRpc(auth, 'sendmessage', {
        msg: {
            from_user_id: '', to_user_id: to, client_id: clientId,
            message_type: 2, message_state: 2, context_token: contextToken,
            item_list: [{ type: 1, text_item: { text } }],
        },
    }, 15_000, signal);
    return result.message_id ? String(result.message_id) : clientId;
}
