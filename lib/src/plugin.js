import { createHash, randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import QRCode from 'qrcode';
import { channelWorkspace, ownerDestination, restrictWeixinAgent, runChats } from './chat.js';
import { bind, ExpiredCredentialError, sendText } from './ilink.js';
import { sendAttachment } from './media.js';
import { polishPrompt } from './prompt-polish.js';
import { DEFAULT_ROLE_ID, parsePolishInput, readRoleSelection, SettingsError, WeixinSettingsStore, writeRoleSelection } from './settings.js';
import { mimeForName, resolveWorkspace } from './tools.js';
import { recordDirectSend } from './channel/message-history.js';
import { ChannelError, deliveryFileNameValid } from './channel/delivery.js';
import { ChannelInbound } from './channel/inbound.js';
import { ChannelRuntime, WeixinChannelService } from './channel/service.js';
import { createChannelModelRouter } from './channel/model-router.js';
import { clawbotCapability } from './clawbot-capability.js';
const AUTH_KEY = 'dsh-weixin/ilink-bot';
const OWNER_GRANT_KEY = 'dsh-weixin/owner-grant';
const ROUTE = 'dsh-weixin/';
const ACTIONS = ['status', 'start', 'verify', 'cancel', 'disconnect', 'push', 'owner-grant', 'settings', 'settings-save', 'role-use', 'role-polish', 'channel-access', 'channel-decide', 'message-history'];
const MAX_FILE_BYTES = 16 * 1024 * 1024;
class PushError extends Error {
}
export function applyWeixin(ctx, config = {}) {
    const settings = new WeixinSettingsStore(ctx);
    const channelCwd = channelWorkspace();
    void channelCwd.catch(() => { });
    const detachRestriction = ctx.on('agent/created', async ({ agent }) => {
        const cwd = await channelCwd;
        if (agent.session.header.cwd === cwd)
            restrictWeixinAgent(agent);
    }, { global: true });
    const lifetime = new AbortController();
    let binding;
    let account;
    let bindingEpoch;
    let polling;
    let disconnecting;
    let refreshingBinding;
    let granting;
    let pushing;
    let channel;
    let channelInbound;
    const modelRouter = createChannelModelRouter(ctx);
    let initializationFailed = false;
    const options = {
        ownerInteractions: config.ownerInteractions === true,
        ownerScheduledPush: config.ownerScheduledPush === true,
    };
    let status = { state: 'starting' };
    const terminal = process.env.DSH_WEIXIN_TERMINAL_BIND === '1' && process.stdin.isTTY === true;
    const init = initialize().catch(() => {
        initializationFailed = true;
        status = { state: 'error', error: '无法初始化微信插件，请检查 DSH 凭据存储和微信工作目录配置。' };
    });
    const channelReady = initializeChannel().catch(() => {
        if (!lifetime.signal.aborted)
            ctx.logger.warn('dsh-weixin: channel service unavailable in this profile');
    });
    ctx.effect(() => async () => {
        lifetime.abort();
        detachRestriction();
        binding?.abort.abort();
        polling?.abort.abort();
        await Promise.allSettled([init, binding?.task, polling?.task, disconnecting, granting, pushing, channelReady, channelInbound?.settle()]);
        await channel?.close();
    }, 'dsh-weixin: stop binding and message polling');
    ctx.inject(['connection'], scope => {
        for (const action of ACTIONS) {
            scope.connection.fetch.register({
                path: `/api/${ROUTE}${action}`,
                methods: ['POST'],
                requestBody: 'buffered',
                fetch: request => respond(action, request),
            });
        }
    });
    async function initialize() {
        if (options.ownerInteractions)
            options.ownerWorkspace = await resolveWorkspace(config.ownerWorkspace);
        await settings.load();
        const record = await ctx.credentials.readRecord(AUTH_KEY);
        lifetime.signal.throwIfAborted();
        if (record?.kind === 'grant') {
            const payload = record.payload;
            if (typeof payload?.token === 'string' && payload.token) {
                const auth = {
                    token: payload.token, botId: payload.botId, baseUrl: payload.baseUrl,
                    ownerId: typeof payload.ownerId === 'string' ? payload.ownerId : undefined,
                };
                const grant = await ctx.credentials.readRecord(OWNER_GRANT_KEY);
                const recorded = grant?.kind === 'grant' ? grant.payload : undefined;
                const epoch = typeof payload.bindingEpoch === 'string' && payload.bindingEpoch ? payload.bindingEpoch : randomUUID();
                if (epoch !== payload.bindingEpoch) {
                    try {
                        await ctx.credentials.modifyRecord(AUTH_KEY, async () => ({ kind: 'grant', payload: { ...payload, bindingEpoch: epoch } }));
                    }
                    catch {
                        connect(auth, undefined, optionsAvailable(auth) && recorded?.id === grantId(auth));
                        return;
                    }
                }
                connect(auth, epoch, optionsAvailable(auth) && recorded?.id === grantId(auth));
                return;
            }
        }
        status = { state: 'disconnected' };
        if (terminal)
            startBinding();
    }
    async function initializeChannel() {
        const profile = ctx.get('profileContext');
        if (typeof profile?.dir !== 'string')
            return;
        const runtime = await ChannelRuntime.open(profile.dir, currentChannelBinding);
        if (lifetime.signal.aborted) {
            await runtime.close();
            return;
        }
        channel = runtime;
        runtime.store.putConsumer({ consumerId: clawbotCapability.consumerId, title: clawbotCapability.title,
            version: '1', description: clawbotCapability.description });
        runtime.store.putTarget({ targetId: clawbotCapability.targetId, title: clawbotCapability.title,
            description: clawbotCapability.description, examples: [...clawbotCapability.examples],
            accepts: ['text', 'file'], repliesWith: ['text', 'file'], ref: { kind: 'clawbot', roleId: DEFAULT_ROLE_ID },
        }, clawbotCapability.consumerId);
        channelInbound = new ChannelInbound(ctx, runtime, modelRouter, clawbotCapability);
        new WeixinChannelService(ctx, runtime);
    }
    function currentChannelBinding() {
        const auth = account;
        if (lifetime.signal.aborted || !auth?.ownerId || !bindingEpoch || !polling || disconnecting || granting
            || status.state !== 'connected')
            return undefined;
        return { auth: { ...auth, ownerId: auth.ownerId }, epoch: bindingEpoch,
            signal: AbortSignal.any([lifetime.signal, polling.abort.signal]), destination: () => ownerDestination(ctx, auth) };
    }
    function optionsAvailable(auth) {
        return Boolean(auth.ownerId && (options.ownerInteractions || options.ownerScheduledPush));
    }
    function grantId(auth) {
        return createHash('sha256').update(JSON.stringify([auth.botId, auth.ownerId, auth.token, options])).digest('hex');
    }
    function connect(auth, epoch, granted = false) {
        if (lifetime.signal.aborted)
            return;
        account = auth;
        bindingEpoch = epoch;
        status = {
            state: 'connected', botId: auth.botId, hasCredential: true, canPush: Boolean(auth.ownerId),
            ownerGrantAvailable: optionsAvailable(auth), ownerGranted: granted,
        };
        const abort = new AbortController();
        const signal = AbortSignal.any([lifetime.signal, abort.signal]);
        polling = {
            abort,
            task: runChats(ctx, auth, signal, granted ? options : { ownerInteractions: false, ownerScheduledPush: false }, settings, {
                builtinInbox: channelReady.then(() => channel && epoch
                    ? { store: channel.store, delivery: channel.delivery, bindingEpoch: epoch } : undefined),
                authorizedCapabilities: () => {
                    const active = currentChannelBinding();
                    return active && active.epoch === epoch ? channel?.authorizedCapabilities(active) ?? [] : [];
                },
                routeInbound: async (text, token, messageId, input) => {
                    await channelReady;
                    const active = currentChannelBinding();
                    if (!active || active.epoch !== epoch || signal.aborted || !channelInbound)
                        return false;
                    return channelInbound.receive(active, text, token, messageId, input);
                },
            }).catch((error) => {
                if (signal.aborted)
                    return;
                status = {
                    state: 'error', botId: auth.botId, hasCredential: true,
                    error: error instanceof ExpiredCredentialError ? '微信连接已失效，请解绑后重新扫码。' : '微信消息服务已停止，请重新连接。',
                };
            }),
        };
    }
    function startBinding() {
        if (binding || account || disconnecting || initializationFailed)
            return;
        lifetime.signal.throwIfAborted();
        const current = { abort: new AbortController() };
        binding = current;
        status = { state: 'starting' };
        const signal = AbortSignal.any([current.abort.signal, lifetime.signal]);
        current.task = bind({
            async showQr(content) {
                const qr = await QRCode.toDataURL(content, { width: 300, margin: 2, errorCorrectionLevel: 'M' });
                signal.throwIfAborted();
                status = { state: 'waiting', qr };
                if (terminal) {
                    const image = await import('qrcode-terminal');
                    signal.throwIfAborted();
                    image.default.generate(content, { small: true });
                    console.info('请使用微信扫描上方二维码。');
                }
            },
            scanned() {
                signal.throwIfAborted();
                status = { state: 'scanned' };
            },
            async verify(challengeSignal) {
                challengeSignal.throwIfAborted();
                status = { state: 'need-verification' };
                if (terminal) {
                    const input = createInterface({ input: process.stdin, output: process.stdout });
                    try {
                        return (await input.question('输入手机微信显示的数字：', { signal: challengeSignal })).trim();
                    }
                    finally {
                        input.close();
                    }
                }
                let onAbort = () => { };
                try {
                    return await new Promise((resolve, reject) => {
                        current.submitCode = resolve;
                        onAbort = () => reject(challengeSignal.reason);
                        challengeSignal.addEventListener('abort', onAbort, { once: true });
                    });
                }
                finally {
                    delete current.submitCode;
                    challengeSignal.removeEventListener('abort', onAbort);
                }
            },
        }, signal).then(async (auth) => {
            signal.throwIfAborted();
            current.committing = true;
            await ctx.credentials.deleteRecord(OWNER_GRANT_KEY);
            const epoch = randomUUID();
            await ctx.credentials.modifyRecord(AUTH_KEY, async () => ({ kind: 'grant', payload: { ...auth, bindingEpoch: epoch } }));
            connect(auth, epoch);
            if (terminal && !lifetime.signal.aborted)
                console.info('微信已连接。');
        }).catch((error) => {
            if (signal.aborted)
                return;
            const message = error instanceof Error && /[\u4e00-\u9fff]/u.test(error.message)
                ? error.message
                : '连接超时或无法保存微信凭据，请重新连接。';
            status = { state: 'error', error: message };
            if (terminal)
                console.warn(message);
        }).finally(() => {
            if (binding === current)
                binding = undefined;
        });
    }
    async function refreshBinding() {
        if (refreshingBinding)
            return refreshingBinding;
        refreshingBinding = (async () => {
            // Only replace a QR while the current binding is still waiting for its
            // first scan. Keep this check and abort together, before the first await.
            if (status.state === 'waiting' && binding && !binding.committing) {
                const current = binding;
                current.abort.abort();
                await current.task;
                if (!account && status.state === 'waiting')
                    status = { state: 'disconnected' };
            }
            if (status.state === 'disconnected' || (status.state === 'error' && !status.hasCredential)) {
                startBinding();
            }
            // starting means a bind is already in flight; scanned, verification,
            // connected, and credential-backed errors must never be interrupted.
        })();
        try {
            await refreshingBinding;
        }
        finally {
            refreshingBinding = undefined;
        }
    }
    function channelAccess() {
        const view = channel?.accessView(true) ?? { ready: false, smartRouting: false, requests: [] };
        const binding = currentChannelBinding();
        if (!binding || !channel)
            return view;
        const runtime = channel;
        const recent = runtime.store.listRoutes(binding.epoch, binding.auth.ownerId, 8).reverse().map(record => {
            const target = record.targetId ? runtime.targets.get(record.targetId) : undefined;
            const allowed = target && (runtime.targetAllowed(target, binding, 'inbound.auto') || runtime.targetAllowed(target, binding, 'inbound.explicit'));
            const capability = record.decision === 'default' ? clawbotCapability.title : allowed ? target.target.title : undefined;
            return { at: record.createdAt, decision: record.decision, strategy: record.strategy,
                outcome: record.outcome, capability, replied: Boolean(record.replyText || record.hasFile) };
        });
        return { ...view, routing: { source: 'built-in', decisionMode: 'model-only', recent } };
    }
    async function disconnect() {
        if (disconnecting)
            return disconnecting;
        if (!account)
            return;
        disconnecting = (async () => {
            await granting?.catch(() => { });
            polling?.abort.abort();
            await Promise.allSettled([polling?.task, pushing]);
            try {
                await ctx.credentials.deleteRecord(OWNER_GRANT_KEY);
                await ctx.credentials.deleteRecord(AUTH_KEY);
            }
            catch (error) {
                if (account)
                    connect(account, bindingEpoch);
                throw error;
            }
            if (bindingEpoch && account?.ownerId)
                channel?.store.clearRoutingHistory(bindingEpoch, account.ownerId);
            account = undefined;
            bindingEpoch = undefined;
            polling = undefined;
            status = { state: 'disconnected' };
        })();
        try {
            await disconnecting;
        }
        finally {
            disconnecting = undefined;
        }
    }
    async function respond(action, request) {
        const headers = { 'Cache-Control': 'no-store' };
        let incoming;
        try {
            incoming = await request.json();
        }
        catch {
            return new Response(null, { status: 400, headers });
        }
        if (incoming?.type !== 'client-request' || typeof incoming.rpcId !== 'string' || incoming.rpcId.length > 128 || incoming.method !== ROUTE + action) {
            return new Response(null, { status: 400, headers });
        }
        await init;
        let result;
        try {
            const value = await perform(action, incoming.payload, request.signal);
            result = { ok: true, value };
        }
        catch (error) {
            const message = error instanceof PushError || error instanceof SettingsError || error instanceof ChannelError
                ? error.message
                : action === 'settings' || action === 'settings-save'
                    ? '无法读取或保存微信 ClawBot 设置，请重试。'
                    : '微信连接操作失败，请刷新状态后重试。';
            const code = error instanceof SettingsError ? `dsh-weixin/settings-${error.code}`
                : error instanceof ChannelError ? `dsh-weixin/channel-${error.code}` : 'dsh-weixin/operation-failed';
            result = { ok: false, error: { code, message, details: {} } };
        }
        return Response.json({ type: 'server-response', rpcId: incoming.rpcId, result }, { headers });
    }
    async function currentOwnerRole() {
        const auth = account;
        if (!auth?.ownerId)
            return null;
        const selected = await readRoleSelection(ctx, auth, auth.ownerId);
        return settings.role(selected)?.id ?? DEFAULT_ROLE_ID;
    }
    async function perform(action, payload, requestSignal) {
        lifetime.signal.throwIfAborted();
        switch (action) {
            case 'status': {
                const activeRoleId = await currentOwnerRole();
                return activeRoleId === null ? status : { ...status, activeRoleId };
            }
            case 'start':
                if (payload?.refresh === true)
                    await refreshBinding();
                else
                    startBinding();
                break;
            case 'verify': {
                const code = payload?.code;
                if (!binding?.submitCode || typeof code !== 'string' || !/^\d{4,8}$/u.test(code)) {
                    throw new Error('Invalid or unexpected verification code');
                }
                const submit = binding.submitCode;
                delete binding.submitCode;
                submit(code);
                status = { state: 'scanned' };
                break;
            }
            case 'cancel':
                if (binding && !binding.committing) {
                    const current = binding;
                    current.abort.abort();
                    await current.task;
                    if (!binding && !account)
                        status = { state: 'disconnected' };
                }
                break;
            case 'disconnect':
                await disconnect();
                break;
            case 'push':
                await push(payload, requestSignal);
                break;
            case 'owner-grant':
                await changeOwnerGrant(payload?.enabled);
                break;
            case 'settings':
                return {
                    ...await settings.page(AbortSignal.any([lifetime.signal, requestSignal])),
                    roles: settings.roles, activeRoleId: await currentOwnerRole(),
                };
            case 'settings-save':
                return settings.save(payload, AbortSignal.any([lifetime.signal, requestSignal]));
            case 'role-use': {
                const auth = account;
                const roleId = payload?.roleId;
                if (!auth?.ownerId || status.state !== 'connected' || disconnecting || typeof roleId !== 'string' || !settings.role(roleId)) {
                    throw new SettingsError('当前微信账号无法切换到这个角色。', 'switch-unavailable');
                }
                await writeRoleSelection(ctx, auth, auth.ownerId, roleId);
                return { activeRoleId: roleId };
            }
            case 'role-polish': {
                const input = parsePolishInput(payload);
                return polishPrompt(ctx, input, AbortSignal.any([lifetime.signal, requestSignal]));
            }
            case 'message-history': {
                await channelReady;
                const binding = currentChannelBinding();
                const query = (payload ?? {});
                if (query.id !== undefined) {
                    if (typeof query.id !== 'string' || !query.id || query.id.length > 256) {
                        throw new ChannelError('invalid_history', '消息记录请求无效。');
                    }
                    const detail = binding && channel?.store.messageDetails(binding.epoch, query.id);
                    if (!detail)
                        throw new ChannelError('message_not_found', '这条消息已不可用。');
                    return detail;
                }
                if ((query.direction !== undefined && query.direction !== 'inbound' && query.direction !== 'outbound')
                    || (query.before !== undefined && (typeof query.before !== 'string' || !query.before || query.before.length > 256))) {
                    throw new ChannelError('invalid_history', '消息记录筛选无效。');
                }
                return binding && channel ? channel.store.listMessages(binding.epoch, {
                    direction: query.direction, before: query.before, limit: 40,
                }) : { items: [] };
            }
            case 'channel-access':
                await channelReady;
                return channelAccess();
            case 'channel-decide': {
                await channelReady;
                const { id, decision } = (payload ?? {});
                if (!channel || typeof id !== 'string' || !/^[0-9a-f-]{36}$/u.test(id)
                    || (decision !== 'approved' && decision !== 'denied' && decision !== 'revoked')) {
                    throw new ChannelError('invalid_access', '这项微信通道申请无效。');
                }
                channel.decideAccess(id, decision);
                return channelAccess();
            }
        }
        return status;
    }
    async function changeOwnerGrant(enabled) {
        const auth = account;
        if (typeof enabled !== 'boolean' || !auth || !optionsAvailable(auth) || status.state !== 'connected' || disconnecting || granting) {
            throw new PushError('当前连接无法设置微信远程授权。');
        }
        if (status.ownerGranted === enabled)
            return;
        granting = (async () => {
            polling?.abort.abort();
            await Promise.allSettled([polling?.task, pushing]);
            let saved = false;
            try {
                if (enabled)
                    await ctx.credentials.modifyRecord(OWNER_GRANT_KEY, async () => ({ kind: 'grant', payload: { id: grantId(auth) } }));
                else
                    await ctx.credentials.deleteRecord(OWNER_GRANT_KEY);
                saved = true;
            }
            finally {
                if (!disconnecting && account === auth)
                    connect(auth, bindingEpoch, saved && enabled);
            }
        })();
        try {
            await granting;
        }
        finally {
            granting = undefined;
        }
    }
    async function push(payload, requestSignal) {
        const auth = account;
        if (!auth?.ownerId || !polling || disconnecting || granting || status.state !== 'connected')
            throw new PushError('请先扫码连接微信。');
        if (pushing)
            throw new PushError('有一条消息正在发送，请稍后再试。');
        const signal = AbortSignal.any([requestSignal, polling.abort.signal, lifetime.signal]);
        const input = payload;
        const text = typeof input?.text === 'string' ? input.text.trim() : '';
        if (Array.from(text).length > 6000)
            throw new PushError('文字不得超过 6000 字符。');
        const source = input?.file;
        if (!text && !source)
            throw new PushError('请填写文字或选择一个文件。');
        let attachment;
        if (source) {
            const { name, data } = source;
            if (typeof name !== 'string' || !deliveryFileNameValid(name)
                || typeof data !== 'string' || data.length > Math.ceil(MAX_FILE_BYTES / 3) * 4
                || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(data)) {
                throw new PushError('文件无效或超过 16 MiB。');
            }
            const bytes = Buffer.from(data, 'base64');
            if (bytes.length === 0 || bytes.length > MAX_FILE_BYTES)
                throw new PushError('文件无效或超过 16 MiB。');
            attachment = { name, bytes, mime: mimeForName(name) };
        }
        pushing = (async () => {
            const target = await ownerDestination(ctx, auth);
            if (!target)
                throw new PushError('请先用扫码账号向微信 ClawBot 发一条消息，再发送推送。');
            if (channel && currentChannelBinding()) {
                const result = await channel.webPush({ text, file: attachment }, typeof input?.key === 'string' ? input.key : randomUUID(), signal);
                if (result?.status === 'accepted')
                    return;
                throw new PushError(result?.status === 'partial' || result?.status === 'unknown'
                    ? '部分内容可能已发送，请在微信中查看。' : '微信推送失败，请回到微信发一条新消息后重试。');
            }
            let textSent = false;
            try {
                if (text) {
                    const characters = Array.from(text);
                    for (let offset = 0; offset < characters.length; offset += 2000) {
                        const chunk = characters.slice(offset, offset + 2000).join('');
                        await recordDirectSend(channel && bindingEpoch ? { store: channel.store, bindingEpoch } : undefined, { peerId: target.to, source: 'DSH Web 推送', text: chunk }, () => sendText(auth, target.to, chunk, target.contextToken, signal));
                        textSent = true;
                    }
                }
                if (attachment) {
                    const file = attachment;
                    await recordDirectSend(channel && bindingEpoch ? { store: channel.store, bindingEpoch } : undefined, { peerId: target.to, source: 'DSH Web 推送', attachments: [file.name] }, () => sendAttachment(auth, target, file, signal));
                }
            }
            catch {
                throw new PushError(textSent ? '部分内容可能已发送，请在微信中查看。' : '微信推送失败，请回到微信发一条新消息后重试。');
            }
        })();
        try {
            await pushing;
        }
        finally {
            pushing = undefined;
        }
    }
}
