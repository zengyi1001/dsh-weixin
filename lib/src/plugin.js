import { AccountConfigStore } from './accounts/store.js';
import { listSelectableSessions, WeixinSessionRouter } from './accounts/session-router.js';
import { WeixinAccountManager } from './accounts/manager.js';
import { normalizeAccountRouting, } from './accounts/types.js';
import { channelWorkspace, restrictWeixinAgent } from './chat.js';
import { DEFAULT_ROLE_ID } from './settings.js';
import { ChannelError } from './channel/delivery.js';
import { ChannelInbound } from './channel/inbound.js';
import { ChannelRuntime, WeixinChannelService } from './channel/service.js';
import { clawbotCapability } from './clawbot-capability.js';
const ROUTE = 'dsh-weixin/';
const ACTIONS = [
    'status', 'start', 'verify', 'cancel', 'disconnect',
    'accounts', 'account-bind-start', 'account-bind-status', 'account-bind-verify', 'account-bind-cancel',
    'account-configure', 'account-disconnect', 'sessions',
    'channel-access', 'channel-configure', 'message-history',
];
function parseModeUpdate(value) {
    const input = value;
    const ids = (items) => Array.isArray(items) && items.length <= 256
        && items.every(id => typeof id === 'string' && /^[0-9a-f]{64}$/u.test(id));
    if (!input || typeof input.bindingId !== 'string' || !/^[0-9a-f]{64}$/u.test(input.bindingId)
        || typeof input.expectedRevision !== 'number' || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0
        || typeof input.pushRestricted !== 'boolean' || !ids(input.inboundPlugins) || !ids(input.pushPlugins)) {
        throw new ChannelError('invalid_access', '插件授权设置无效。');
    }
    return {
        mode: 'normal',
        bindingId: input.bindingId,
        expectedRevision: input.expectedRevision,
        pushRestricted: input.pushRestricted,
        inboundPlugins: [...new Set(input.inboundPlugins)],
        pushPlugins: [...new Set(input.pushPlugins)],
    };
}
function parseAccountUpdate(value) {
    const input = value;
    if (!input || typeof input.accountId !== 'string' || !input.accountId.trim() || input.accountId.length > 128) {
        throw new ChannelError('invalid_access', '微信账号标识无效。');
    }
    if (typeof input.expectedRevision !== 'number' || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) {
        throw new ChannelError('invalid_access', '配置版本无效，请刷新后重试。');
    }
    const update = { expectedRevision: input.expectedRevision };
    if (input.label !== undefined) {
        if (typeof input.label !== 'string')
            throw new ChannelError('invalid_access', '备注名无效。');
        update.label = input.label;
    }
    if (input.enabled !== undefined) {
        if (typeof input.enabled !== 'boolean')
            throw new ChannelError('invalid_access', '启用状态无效。');
        update.enabled = input.enabled;
    }
    if (input.routing !== undefined) {
        update.routing = normalizeAccountRouting(input.routing);
    }
    if (input.inboundPlugins !== undefined) {
        if (!Array.isArray(input.inboundPlugins) || input.inboundPlugins.length > 256
            || !input.inboundPlugins.every(id => typeof id === 'string' && id.length > 0 && id.length <= 128)) {
            throw new ChannelError('invalid_access', '插件工具白名单无效。');
        }
        update.inboundPlugins = [...new Set(input.inboundPlugins)];
    }
    return { accountId: input.accountId.trim(), update };
}
export function applyWeixin(ctx, _config = {}) {
    const channelCwd = channelWorkspace();
    void channelCwd.catch(() => { });
    const detachRestriction = ctx.on('agent/created', async ({ agent }) => {
        const cwd = await channelCwd;
        if (agent.session.header.cwd === cwd)
            restrictWeixinAgent(agent, true);
    }, { global: true });
    const lifetime = new AbortController();
    let channel;
    let accountStore;
    let sessionRouter;
    let accountManager;
    let initializationError;
    const terminal = process.env.DSH_WEIXIN_TERMINAL_BIND === '1' && process.stdin.isTTY === true;
    ctx.tools.register({
        name: 'weixin_send',
        description: 'Send text to the Weixin user bound to this DSH session. Specify their exact weixinUserId. Requires user confirmation.',
        parameters: {
            type: 'object',
            properties: { weixinUserId: { type: 'string' }, text: { type: 'string' } },
            required: ['weixinUserId', 'text'],
            additionalProperties: false,
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
        async execute(args, exec) {
            const manager = accountManager;
            const router = sessionRouter;
            if (!manager || !router)
                throw new ChannelError('channel_unavailable', '微信通道暂不可用。');
            const { weixinUserId, text } = args ?? {};
            const agent = exec.agent;
            if (!agent || typeof text !== 'string' || !text.trim() || Array.from(text).length > 6000) {
                throw new ChannelError('invalid_text', '请提供有效的微信消息。');
            }
            if (typeof weixinUserId !== 'string' || !weixinUserId.trim() || weixinUserId.length > 256) {
                throw new ChannelError('invalid_access', '请提供要接收消息的微信用户 ID。');
            }
            const source = router.currentWeixinSource(agent);
            if (source && source.weixinUserId !== weixinUserId) {
                throw new ChannelError('permission_denied', '发送目标必须与当前微信消息的来源用户一致。');
            }
            const recipient = manager.pushRecipient(weixinUserId, source?.bindingEpoch, agent.id);
            if (!recipient)
                throw new ChannelError('permission_denied', '当前 DSH 会话未绑定该微信用户，或该微信用户暂不可接收通知。');
            const signal = AbortSignal.any([exec.signal, lifetime.signal]);
            const approval = await ctx.approval.request({
                agent,
                callId: exec.callId,
                toolName: exec.name,
                reason: `发送给「${recipient.label}」（${weixinUserId}）\n\n${text}`,
                signal,
            });
            signal.throwIfAborted();
            if (approval !== 'allowed-once')
                throw new ChannelError('permission_denied', '本次微信发送未获批准。');
            if (router.currentWeixinSource(agent)?.messageId !== source?.messageId) {
                throw new ChannelError('permission_denied', '微信消息来源已变化，请重新发起发送。');
            }
            const result = await manager.sendProactivePush({
                text,
                weixinUserId,
                bindingEpoch: recipient.bindingEpoch,
                sessionId: agent.id,
                accountRevision: recipient.accountRevision,
                fromCurrentTurn: Boolean(source),
                source: 'DSH Agent',
                businessId: 'dsh-weixin/agent-push',
                signal,
            });
            if (result.eligibleCount === 0) {
                throw new ChannelError('permission_denied', '该微信用户已无法接收主动推送。');
            }
            if (result.deliveredCount > 0)
                return `微信消息已发送给「${recipient.label}」。`;
            throw new ChannelError('delivery_failed', '微信发送未确认，请先在微信检查送达情况。');
        },
    }, {
        when: ({ agent }) => Boolean(agent && accountManager?.canAgentPush(agent.id)),
    });
    const ready = initializeAll().catch(() => {
        initializationError = '无法初始化微信插件，请检查 DSH 凭据存储和工作目录配置。';
    });
    ctx.effect(() => async () => {
        lifetime.abort();
        detachRestriction();
        await ready.catch(() => { });
        await accountManager?.close();
        await sessionRouter?.dispose();
        await channel?.close();
    }, 'dsh-weixin: stop multi-user polling and router');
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
    function currentChannelBinding() {
        return accountManager?.primaryBinding();
    }
    async function initializeAll() {
        const profile = ctx.get('profileContext');
        if (typeof profile?.dir !== 'string') {
            throw new Error('Missing profileContext dir');
        }
        const runtime = await ChannelRuntime.open(profile.dir, currentChannelBinding);
        if (lifetime.signal.aborted) {
            await runtime.close();
            return;
        }
        channel = runtime;
        runtime.store.putConsumer({
            consumerId: clawbotCapability.consumerId,
            title: clawbotCapability.title,
            version: '1',
            description: clawbotCapability.description,
        });
        runtime.store.putTarget({
            targetId: clawbotCapability.targetId,
            title: clawbotCapability.title,
            description: clawbotCapability.description,
            examples: [...clawbotCapability.examples],
            accepts: ['text', 'file'],
            repliesWith: ['text', 'file'],
            ref: { kind: 'clawbot', roleId: DEFAULT_ROLE_ID },
        }, clawbotCapability.consumerId);
        const accounts = new AccountConfigStore(runtime.store.database());
        accountStore = accounts;
        runtime.inboxSelection = epoch => {
            const account = accounts.list().find(item => item.bindingEpoch === epoch);
            return account?.routing.mode === 'inbox' ? account.routing : undefined;
        };
        runtime.allBindings = () => accountManager?.activeBindings() ?? [];
        const inbound = new ChannelInbound(ctx, runtime);
        const router = new WeixinSessionRouter({
            ctx,
            store: runtime.store,
            accounts,
            signal: lifetime.signal,
            deliverReply: async (item) => {
                await accountManager?.deliverReply(item.accountId, item.peerId, item.contextToken, item.text, item.requestId);
            },
            showTyping: async (accountId, peerId, contextToken, turnSignal) => {
                await accountManager?.sendTypingIndicator(accountId, peerId, contextToken, turnSignal);
            },
            installAgentTools: (accountId, agentCtx, isWeixinTurn) => runtime.agentTools.install(agentCtx, () => isWeixinTurn() && accounts.get(accountId)?.enabled === true),
        });
        sessionRouter = router;
        const manager = new WeixinAccountManager({
            ctx,
            store: runtime.store,
            accounts,
            router,
            signal: lifetime.signal,
            terminal,
            listPlugins: () => runtime.listPlugins(),
            listInboxTargets: () => runtime.listInboxTargets(),
            deliverToInbox: (binding, text, token, messageId, attachments) => inbound.receiveInbox(binding, text, token, messageId, attachments),
        });
        accountManager = manager;
        runtime.setTargetedPushEnabled((bindingEpoch, weixinUserId) => Boolean(manager.pushRecipient(weixinUserId, bindingEpoch)), () => accounts.list().length === 1);
        new WeixinChannelService(ctx, runtime);
        await manager.initialize();
        if (terminal && manager.listViews().accounts.length === 0) {
            manager.startBind();
        }
    }
    function legacyStatus() {
        if (initializationError)
            return { state: 'error', error: initializationError };
        if (!accountManager)
            return { state: 'starting' };
        const overview = accountManager.listViews();
        if (overview.bind.state !== 'idle') {
            return {
                state: overview.bind.state,
                qr: overview.bind.qr,
                error: overview.bind.error,
            };
        }
        const connected = overview.accounts.find(a => a.state === 'connected');
        if (connected) {
            return {
                state: 'connected',
                botId: connected.botId,
                hasCredential: true,
                canPush: overview.accounts.some(a => a.canPush),
            };
        }
        const errored = overview.accounts.find(a => a.state === 'expired' || a.state === 'error');
        if (errored) {
            return {
                state: 'error',
                botId: errored.botId,
                hasCredential: true,
                error: errored.error,
            };
        }
        return { state: 'disconnected' };
    }
    function channelAccess() {
        const view = channel?.accessView(false) ?? { ready: false, smartRouting: false, requests: [] };
        return { ...view, exclusive: undefined };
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
        await ready;
        let result;
        try {
            const value = await perform(action, incoming.payload);
            result = { ok: true, value };
        }
        catch (error) {
            const message = error instanceof ChannelError
                ? error.message
                : '微信操作失败，请刷新状态后重试。';
            const code = error instanceof ChannelError ? `dsh-weixin/channel-${error.code}` : 'dsh-weixin/operation-failed';
            result = { ok: false, error: { code, message, details: {} } };
        }
        return Response.json({ type: 'server-response', rpcId: incoming.rpcId, result }, { headers });
    }
    async function perform(action, payload) {
        lifetime.signal.throwIfAborted();
        if (!accountManager || !channel || !accountStore) {
            if (action === 'status')
                return legacyStatus();
            throw new ChannelError('channel_unavailable', initializationError ?? '微信通道暂不可用。');
        }
        switch (action) {
            case 'accounts':
                return accountManager.listViews();
            case 'account-bind-start': {
                const targetId = payload?.accountId;
                const accountId = typeof targetId === 'string' && targetId.trim() ? targetId.trim() : undefined;
                return accountManager.startBind(accountId);
            }
            case 'account-bind-status':
                return accountManager.bindStatus();
            case 'account-bind-verify': {
                const code = payload?.code;
                if (typeof code !== 'string')
                    throw new ChannelError('invalid_access', '请输入验证码。');
                return accountManager.submitVerifyCode(code.trim());
            }
            case 'account-bind-cancel':
                return accountManager.cancelBind();
            case 'account-configure': {
                const { accountId, update } = parseAccountUpdate(payload);
                if (update.routing?.mode === 'inbox'
                    && !channel.listInboxTargets().some(item => item.id === update.routing?.inboxTargetId)) {
                    throw new ChannelError('invalid_access', '请选择已注册且在线的插件收件箱。');
                }
                return accountManager.configureAccount(accountId, update);
            }
            case 'account-disconnect': {
                const accountId = payload?.accountId;
                if (typeof accountId !== 'string' || !accountId.trim()) {
                    throw new ChannelError('invalid_access', '请指定要解绑的微信账号。');
                }
                return accountManager.disconnectAccount(accountId.trim());
            }
            case 'sessions': {
                const query = typeof payload?.query === 'string'
                    ? payload.query
                    : '';
                return { items: await listSelectableSessions(ctx, query) };
            }
            case 'status':
                return legacyStatus();
            case 'start':
                accountManager.startBind();
                return legacyStatus();
            case 'verify': {
                const code = payload?.code;
                if (typeof code !== 'string')
                    throw new ChannelError('invalid_access', '请输入验证码。');
                accountManager.submitVerifyCode(code.trim());
                return legacyStatus();
            }
            case 'cancel':
                await accountManager.cancelBind();
                return legacyStatus();
            case 'disconnect': {
                const first = accountManager.listViews().accounts[0];
                if (first)
                    await accountManager.disconnectAccount(first.accountId);
                return legacyStatus();
            }
            case 'channel-access': {
                const accountId = typeof payload?.accountId === 'string'
                    ? payload.accountId.trim()
                    : '';
                if (accountId) {
                    const epoch = accountManager.bindingEpochForAccount(accountId);
                    if (!epoch)
                        throw new ChannelError('invalid_access', '未找到指定的微信账号。');
                    return channel.accessViewForEpoch(epoch);
                }
                return channelAccess();
            }
            case 'channel-configure': {
                const accountId = typeof payload?.accountId === 'string'
                    ? payload.accountId.trim()
                    : '';
                const update = parseModeUpdate(payload);
                if (accountId) {
                    const epoch = accountManager.bindingEpochForAccount(accountId);
                    if (!epoch)
                        throw new ChannelError('invalid_access', '未找到指定的微信账号。');
                    channel.configureModeForEpoch(epoch, update);
                    return channel.accessViewForEpoch(epoch);
                }
                channel.configureMode(update);
                return channelAccess();
            }
            case 'message-history': {
                const query = (payload ?? {});
                const selectedEpoch = typeof query.accountId === 'string' && query.accountId.trim()
                    ? accountManager.bindingEpochForAccount(query.accountId.trim())
                    : currentChannelBinding()?.epoch ?? accountManager.listViews().accounts[0]?.bindingEpoch;
                if (!selectedEpoch)
                    return { items: [] };
                if (query.id !== undefined) {
                    if (typeof query.id !== 'string' || !query.id || query.id.length > 256) {
                        throw new ChannelError('invalid_history', '消息记录请求无效。');
                    }
                    const detail = channel.store.messageDetails(selectedEpoch, query.id);
                    if (!detail)
                        throw new ChannelError('message_not_found', '这条消息已不可用。');
                    return detail;
                }
                if (query.view === 'businesses')
                    return channel.store.listMessageBusinesses(selectedEpoch);
                if (query.before !== undefined && (typeof query.before !== 'string' || !query.before || query.before.length > 256)) {
                    throw new ChannelError('invalid_history', '消息记录筛选无效。');
                }
                if (query.view === 'groups' || query.view === 'group-messages') {
                    if (typeof query.businessId !== 'string' || !query.businessId || query.businessId.length > 256
                        || (query.search !== undefined && (typeof query.search !== 'string' || query.search.length > 200))) {
                        throw new ChannelError('invalid_history', '消息记录筛选无效。');
                    }
                    const { businessId, before, search, groupId } = query;
                    if (query.view === 'group-messages') {
                        if (typeof groupId !== 'string' || !groupId || groupId.length > 256) {
                            throw new ChannelError('invalid_history', '消息记录筛选无效。');
                        }
                        return channel.store.listGroupMessages(selectedEpoch, { businessId, groupId, search, before, limit: 50 });
                    }
                    return channel.store.listMessageGroups(selectedEpoch, { businessId, search, before, limit: 40 });
                }
                if (query.view !== undefined && query.view !== 'time') {
                    throw new ChannelError('invalid_history', '消息记录请求无效。');
                }
                if (query.direction !== undefined && query.direction !== 'inbound' && query.direction !== 'outbound') {
                    throw new ChannelError('invalid_history', '消息记录筛选无效。');
                }
                return channel.store.listMessages(selectedEpoch, {
                    direction: query.direction,
                    before: query.before,
                    limit: 40,
                });
            }
        }
    }
}
