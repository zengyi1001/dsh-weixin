import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { createInterface } from 'node:readline/promises';
import QRCode from 'qrcode';
import { admitWeixinMessage } from '../attachments.js';
import { ChannelError } from '../channel/delivery.js';
import { recordDirectSend } from '../channel/message-history.js';
import { bind, ExpiredCredentialError, getUpdates, sendText, sendTyping, typingTicket, } from '../ilink.js';
import { sendAttachment } from '../media.js';
const LEGACY_AUTH_KEY = 'dsh-weixin/ilink-bot';
const ACCOUNTS_INDEX_KEY = 'dsh-weixin/accounts';
function accountAuthKey(accountId) {
    return `dsh-weixin/account-auth-${accountId}`;
}
function splitText(text, limit = 1800) {
    const chars = Array.from(text);
    if (chars.length <= limit)
        return [text];
    const chunks = [];
    for (let i = 0; i < chars.length; i += limit)
        chunks.push(chars.slice(i, i + limit).join(''));
    return chunks;
}
export class WeixinAccountManager {
    deps;
    runtime = new Map();
    bindSession;
    bindView = { state: 'idle' };
    transport;
    constructor(deps) {
        this.deps = deps;
        this.transport = {
            bind: deps.transport?.bind ?? bind,
            getUpdates: deps.transport?.getUpdates ?? getUpdates,
            sendText: deps.transport?.sendText ?? sendText,
            sendAttachment: deps.transport?.sendAttachment ?? sendAttachment,
            typingTicket: deps.transport?.typingTicket ?? typingTicket,
            sendTyping: deps.transport?.sendTyping ?? sendTyping,
        };
    }
    async initialize() {
        const indexRecord = await this.deps.ctx.credentials.readRecord(ACCOUNTS_INDEX_KEY);
        const indexPayload = indexRecord?.kind === 'grant'
            ? indexRecord.payload
            : undefined;
        let accountIds = Array.isArray(indexPayload?.accountIds)
            ? [...new Set(indexPayload.accountIds.filter((id) => typeof id === 'string' && id.length > 0))]
            : [];
        if (accountIds.length === 0) {
            const migrated = await this.migrateLegacyAccount();
            if (migrated)
                accountIds = [migrated];
        }
        for (const accountId of accountIds) {
            const rec = await this.deps.ctx.credentials.readRecord(accountAuthKey(accountId));
            const payload = rec?.kind === 'grant' ? rec.payload : undefined;
            if (!payload || typeof payload.token !== 'string' || !payload.token)
                continue;
            const auth = {
                token: payload.token,
                botId: payload.botId,
                ownerId: typeof payload.ownerId === 'string' ? payload.ownerId : undefined,
                baseUrl: payload.baseUrl,
            };
            const bindingEpoch = typeof payload.bindingEpoch === 'string' && payload.bindingEpoch
                ? payload.bindingEpoch
                : randomUUID();
            let config = this.deps.accounts.get(accountId);
            if (!config) {
                config = this.deps.accounts.create({
                    accountId,
                    bindingEpoch,
                    label: auth.botId ? `微信 ${auth.botId.slice(-6)}` : '微信用户',
                    enabled: true,
                    allowPush: false,
                });
            }
            const entry = {
                accountId,
                auth,
                bindingEpoch,
                cursor: typeof payload.cursor === 'string' ? payload.cursor : '',
                ownerContext: typeof payload.ownerContext === 'string' ? payload.ownerContext : undefined,
                seen: Array.isArray(payload.seen) ? payload.seen.filter((s) => typeof s === 'string').slice(-2000) : [],
                state: config.enabled ? 'connecting' : 'disabled',
                outboundQueue: Promise.resolve(),
            };
            this.runtime.set(accountId, entry);
            if (config.enabled)
                this.startPolling(entry);
        }
    }
    async migrateLegacyAccount() {
        const legacy = await this.deps.ctx.credentials.readRecord(LEGACY_AUTH_KEY);
        if (legacy?.kind !== 'grant')
            return undefined;
        const payload = legacy.payload;
        if (!payload || typeof payload.token !== 'string' || !payload.token)
            return undefined;
        const accountId = randomUUID();
        const bindingEpoch = typeof payload.bindingEpoch === 'string' && payload.bindingEpoch
            ? payload.bindingEpoch
            : randomUUID();
        const auth = {
            token: payload.token,
            botId: payload.botId,
            ownerId: typeof payload.ownerId === 'string' ? payload.ownerId : undefined,
            baseUrl: payload.baseUrl,
        };
        const legacyInboundPlugins = this.deps.store
            ? this.deps.store.modeSettings(bindingEpoch).inboundPlugins
            : [];
        await this.saveAccountAuth(accountId, { ...auth, bindingEpoch });
        await this.saveAccountIndex([accountId]);
        if (!this.deps.accounts.get(accountId)) {
            this.deps.accounts.create({
                accountId,
                bindingEpoch,
                label: '默认微信账号',
                enabled: true,
                allowPush: true,
                inboundPlugins: legacyInboundPlugins,
            });
        }
        return accountId;
    }
    async saveAccountIndex(accountIds) {
        await this.deps.ctx.credentials.modifyRecord(ACCOUNTS_INDEX_KEY, async () => ({
            kind: 'grant',
            payload: { accountIds: [...new Set(accountIds)] },
        }));
    }
    async saveAccountAuth(accountId, data) {
        await this.deps.ctx.credentials.modifyRecord(accountAuthKey(accountId), async () => ({
            kind: 'grant',
            payload: {
                token: data.token,
                ...(data.botId ? { botId: data.botId } : {}),
                ...(data.ownerId ? { ownerId: data.ownerId } : {}),
                ...(data.baseUrl ? { baseUrl: data.baseUrl } : {}),
                bindingEpoch: data.bindingEpoch,
                ...(data.cursor ? { cursor: data.cursor } : {}),
                ...(data.ownerContext ? { ownerContext: data.ownerContext } : {}),
                ...(data.seen?.length ? { seen: data.seen.slice(-2000) } : {}),
            },
        }));
    }
    listViews() {
        const configs = this.deps.accounts.list();
        const accounts = configs.map(config => {
            const rt = this.runtime.get(config.accountId);
            const state = !config.enabled
                ? 'disabled'
                : rt?.state ?? 'error';
            return {
                accountId: config.accountId,
                bindingEpoch: config.bindingEpoch,
                botId: rt?.auth.botId,
                ownerId: rt?.auth.ownerId,
                label: config.label,
                enabled: config.enabled,
                allowPush: config.allowPush,
                state,
                ...(rt?.error ? { error: rt.error } : {}),
                canPush: Boolean(config.enabled && state === 'connected' && rt?.auth.ownerId && rt?.ownerContext),
                routing: config.routing,
                inboundPlugins: config.inboundPlugins,
                revision: config.revision,
                createdAt: config.createdAt,
                updatedAt: config.updatedAt,
            };
        });
        return {
            accounts,
            bind: { ...this.bindView },
            plugins: this.deps.listPlugins?.() ?? [],
            inboxTargets: this.deps.listInboxTargets?.() ?? [],
        };
    }
    primaryBinding() {
        return this.activeBindings()[0];
    }
    activeBindings() {
        const bindings = [];
        for (const config of this.deps.accounts.list()) {
            if (!config.enabled)
                continue;
            const rt = this.runtime.get(config.accountId);
            if (!rt || rt.state !== 'connected' || !rt.auth.ownerId || !rt.abort)
                continue;
            bindings.push({
                auth: { ...rt.auth, ownerId: rt.auth.ownerId },
                epoch: rt.bindingEpoch,
                signal: AbortSignal.any([this.deps.signal, rt.abort.signal]),
                destination: async () => rt.ownerContext && rt.auth.ownerId
                    ? { to: rt.auth.ownerId, contextToken: rt.ownerContext }
                    : undefined,
            });
        }
        return bindings;
    }
    bindingEpochForAccount(accountId) {
        return this.deps.accounts.get(accountId)?.bindingEpoch;
    }
    pushRecipient(weixinUserId, bindingEpoch, sessionId) {
        const matches = this.listViews().accounts.filter(account => account.enabled && account.state === 'connected'
            && account.ownerId === weixinUserId && (bindingEpoch === undefined || account.bindingEpoch === bindingEpoch));
        const account = matches.length === 1 ? matches[0] : undefined;
        if (account?.canPush && (sessionId === undefined
            || this.deps.router.isBoundPushSession(account.accountId, weixinUserId, sessionId))) {
            return { label: account.label, bindingEpoch: account.bindingEpoch, accountRevision: account.revision };
        }
    }
    canAgentPush(sessionId) {
        return this.listViews().accounts.some(account => account.canPush && account.ownerId
            && this.deps.router.isBoundPushSession(account.accountId, account.ownerId, sessionId));
    }
    bindStatus() {
        return { ...this.bindView };
    }
    startBind(targetAccountId) {
        if (this.bindSession)
            return this.bindStatus();
        if (targetAccountId && !this.deps.accounts.get(targetAccountId)) {
            throw new ChannelError('invalid_access', '未找到要重新绑定的微信账号。');
        }
        const current = { abort: new AbortController(), targetAccountId };
        this.bindSession = current;
        this.bindView = { state: 'starting', ...(targetAccountId ? { accountId: targetAccountId } : {}) };
        const signal = AbortSignal.any([current.abort.signal, this.deps.signal]);
        current.task = this.transport.bind({
            showQr: async (content) => {
                const qr = await QRCode.toDataURL(content, { width: 300, margin: 2, errorCorrectionLevel: 'M' });
                signal.throwIfAborted();
                this.bindView = { state: 'waiting', qr, ...(targetAccountId ? { accountId: targetAccountId } : {}) };
                if (this.deps.terminal) {
                    const image = await import('qrcode-terminal');
                    signal.throwIfAborted();
                    image.default.generate(content, { small: true });
                    console.info('请使用微信扫描上方二维码。');
                }
            },
            scanned: () => {
                signal.throwIfAborted();
                this.bindView = { state: 'scanned', ...(targetAccountId ? { accountId: targetAccountId } : {}) };
            },
            verify: async (challengeSignal) => {
                challengeSignal.throwIfAborted();
                this.bindView = { state: 'need-verification', ...(targetAccountId ? { accountId: targetAccountId } : {}) };
                if (this.deps.terminal) {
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
            await this.commitBoundAccount(auth, targetAccountId);
            this.bindView = { state: 'idle' };
        }).catch((error) => {
            if (signal.aborted) {
                this.bindView = { state: 'idle' };
                return;
            }
            const message = error instanceof Error && /[\u4e00-\u9fff]/u.test(error.message)
                ? error.message
                : '连接超时或无法保存微信凭据，请重新扫码。';
            this.bindView = { state: 'error', error: message, ...(targetAccountId ? { accountId: targetAccountId } : {}) };
        }).finally(() => {
            if (this.bindSession === current)
                this.bindSession = undefined;
        });
        return this.bindStatus();
    }
    submitVerifyCode(code) {
        if (!this.bindSession?.submitCode || !/^\d{4,8}$/u.test(code)) {
            throw new ChannelError('invalid_access', '验证码格式无效或当前无需验证。');
        }
        const submit = this.bindSession.submitCode;
        delete this.bindSession.submitCode;
        submit(code);
        this.bindView = { state: 'scanned', ...(this.bindSession.targetAccountId ? { accountId: this.bindSession.targetAccountId } : {}) };
        return this.bindStatus();
    }
    async cancelBind() {
        const current = this.bindSession;
        if (current && !current.committing) {
            current.abort.abort();
            await current.task?.catch(() => { });
        }
        this.bindView = { state: 'idle' };
        return this.bindStatus();
    }
    async commitBoundAccount(auth, targetAccountId) {
        if (targetAccountId) {
            const existing = this.runtime.get(targetAccountId);
            if (existing?.auth.ownerId && existing.auth.ownerId !== auth.ownerId) {
                throw new ChannelError('binding_changed', '请用原绑定的微信账号重新扫码。其他账号请使用「添加微信用户」。');
            }
            await this.stopPolling(targetAccountId);
            const bindingEpoch = existing?.bindingEpoch ?? this.deps.accounts.get(targetAccountId)?.bindingEpoch ?? randomUUID();
            await this.saveAccountAuth(targetAccountId, {
                ...auth,
                bindingEpoch,
                cursor: '',
                ownerContext: undefined,
                seen: [],
            });
            const entry = {
                accountId: targetAccountId,
                auth,
                bindingEpoch,
                cursor: '',
                seen: [],
                state: 'connecting',
                outboundQueue: Promise.resolve(),
            };
            this.runtime.set(targetAccountId, entry);
            const config = this.deps.accounts.get(targetAccountId);
            if (config?.enabled)
                this.startPolling(entry);
            else
                entry.state = 'disabled';
            return;
        }
        const accountId = randomUUID();
        const bindingEpoch = randomUUID();
        const isFirst = this.deps.accounts.list().length === 0;
        await this.saveAccountAuth(accountId, { ...auth, bindingEpoch });
        await this.saveAccountIndex([...this.runtime.keys(), accountId]);
        const label = auth.botId ? `微信 ${auth.botId.slice(-6)}` : `微信用户 ${this.runtime.size + 1}`;
        this.deps.accounts.create({
            accountId,
            bindingEpoch,
            label,
            enabled: true,
            allowPush: isFirst,
        });
        const entry = {
            accountId,
            auth,
            bindingEpoch,
            cursor: '',
            seen: [],
            state: 'connecting',
            outboundQueue: Promise.resolve(),
        };
        this.runtime.set(accountId, entry);
        this.startPolling(entry);
    }
    async configureAccount(accountId, update) {
        const previous = this.deps.accounts.get(accountId);
        if (!previous)
            throw new ChannelError('invalid_access', '未找到指定的微信账号。');
        const updated = this.deps.accounts.update(accountId, update);
        const rt = this.runtime.get(accountId);
        if (rt) {
            if (previous.enabled && !updated.enabled) {
                await this.stopPolling(accountId);
                rt.state = 'disabled';
                rt.error = undefined;
            }
            else if (!previous.enabled && updated.enabled) {
                rt.state = 'connecting';
                rt.error = undefined;
                this.startPolling(rt);
            }
        }
        return this.listViews();
    }
    async disconnectAccount(accountId) {
        await this.stopPolling(accountId);
        await this.deps.router.clearAccount(accountId);
        this.runtime.delete(accountId);
        this.deps.accounts.delete(accountId);
        await this.deps.ctx.credentials.deleteRecord(accountAuthKey(accountId)).catch(() => { });
        await this.saveAccountIndex([...this.runtime.keys()]);
        return this.listViews();
    }
    async deliverReply(accountId, peerId, contextToken, text, requestId) {
        const rt = this.runtime.get(accountId);
        if (!rt)
            return;
        const chunks = splitText(text);
        await this.enqueueOutbound(rt, async () => {
            const signal = rt.abort ? AbortSignal.any([this.deps.signal, rt.abort.signal]) : this.deps.signal;
            for (const chunk of chunks) {
                if (signal.aborted)
                    return;
                await recordDirectSend(this.deps.store ? { store: this.deps.store, bindingEpoch: rt.bindingEpoch } : undefined, { peerId, source: '微信 ClawBot', businessId: 'dsh-weixin/clawbot', text: chunk, requestId }, () => this.transport.sendText(rt.auth, peerId, chunk, contextToken, signal));
            }
        });
    }
    async sendTypingIndicator(accountId, peerId, contextToken, turnSignal) {
        const rt = this.runtime.get(accountId);
        if (!rt || !rt.abort)
            return;
        const active = AbortSignal.any([this.deps.signal, rt.abort.signal, turnSignal]);
        let ticket;
        try {
            ticket = await this.transport.typingTicket(rt.auth, peerId, contextToken, active);
            if (!ticket)
                return;
            while (!active.aborted) {
                await this.transport.sendTyping(rt.auth, peerId, ticket, true, active);
                await sleep(5000, undefined, { signal: active });
            }
        }
        catch {
            // Typing failure never blocks message handling.
        }
        finally {
            if (ticket && !this.deps.signal.aborted) {
                await this.transport.sendTyping(rt.auth, peerId, ticket, false, this.deps.signal).catch(() => { });
            }
        }
    }
    async sendProactivePush(input) {
        const recipient = () => this.pushRecipient(input.weixinUserId, input.bindingEpoch, input.sessionId);
        if (recipient()?.accountRevision !== input.accountRevision) {
            return { eligibleCount: 0, deliveredCount: 0, failedCount: 0 };
        }
        const rt = [...this.runtime.values()].find(account => account.bindingEpoch === input.bindingEpoch
            && account.auth.ownerId === input.weixinUserId);
        if (!rt?.ownerContext)
            return { eligibleCount: 0, deliveredCount: 0, failedCount: 0 };
        const { ownerContext } = rt;
        const signal = AbortSignal.any([this.deps.signal, ...(input.signal ? [input.signal] : [])]);
        try {
            // An Agent sending from the current Weixin turn must not wait for itself.
            if (!input.fromCurrentTurn)
                await this.deps.router.waitForAccountTurnIdle(rt.accountId, signal);
            await this.enqueueOutbound(rt, async () => {
                for (const chunk of splitText(`[通知 · ${input.source}] ${input.text.trim()}`)) {
                    signal.throwIfAborted();
                    if (recipient()?.accountRevision !== input.accountRevision || this.runtime.get(rt.accountId) !== rt) {
                        throw new ChannelError('permission_denied', '会话绑定已变更，无法继续发送。');
                    }
                    await recordDirectSend(this.deps.store ? { store: this.deps.store, bindingEpoch: input.bindingEpoch } : undefined, { peerId: input.weixinUserId, source: input.source, businessId: input.businessId ?? 'dsh-weixin/push', text: chunk }, () => this.transport.sendText(rt.auth, input.weixinUserId, chunk, ownerContext, signal));
                }
            });
            return { eligibleCount: 1, deliveredCount: 1, failedCount: 0 };
        }
        catch {
            return { eligibleCount: 1, deliveredCount: 0, failedCount: 1 };
        }
    }
    enqueueOutbound(rt, task) {
        const next = rt.outboundQueue.catch(() => { }).then(task);
        rt.outboundQueue = next.catch(() => { });
        return next;
    }
    startPolling(rt) {
        if (rt.abort)
            rt.abort.abort();
        const abort = new AbortController();
        rt.abort = abort;
        rt.state = 'connected';
        rt.error = undefined;
        const signal = AbortSignal.any([this.deps.signal, abort.signal]);
        rt.pollTask = (async () => {
            let backoff = 1000;
            let timeout = 40_000;
            while (!signal.aborted) {
                try {
                    const updates = await this.transport.getUpdates(rt.auth, rt.cursor, timeout, signal);
                    const prevCursor = rt.cursor;
                    for (const msg of updates.msgs ?? []) {
                        signal.throwIfAborted();
                        await this.handleInboundMessage(rt, msg, signal);
                    }
                    if (updates.get_updates_buf)
                        rt.cursor = updates.get_updates_buf;
                    if (rt.cursor !== prevCursor || (updates.msgs?.length ?? 0) > 0) {
                        await this.saveAccountAuth(rt.accountId, {
                            ...rt.auth,
                            bindingEpoch: rt.bindingEpoch,
                            cursor: rt.cursor,
                            ownerContext: rt.ownerContext,
                            seen: rt.seen.slice(-2000),
                        }).catch(() => { });
                    }
                    if (updates.longpolling_timeout_ms && updates.longpolling_timeout_ms > 0) {
                        timeout = Math.min(updates.longpolling_timeout_ms + 5000, 120_000);
                    }
                    backoff = 1000;
                    if (rt.state !== 'connected') {
                        rt.state = 'connected';
                        rt.error = undefined;
                    }
                }
                catch (error) {
                    if (signal.aborted)
                        break;
                    if (error instanceof ExpiredCredentialError) {
                        rt.state = 'expired';
                        rt.error = '微信连接已失效，请点击重新扫码。';
                        break;
                    }
                    rt.state = 'connecting';
                    rt.error = '微信长轮询暂时中断，正在自动重连…';
                    await sleep(backoff, undefined, { signal }).catch(() => { });
                    backoff = Math.min(backoff * 2, 30_000);
                }
            }
        })();
    }
    async handleInboundMessage(rt, message, signal) {
        const sender = message.from_user_id;
        const contextToken = message.context_token;
        if (!sender || !contextToken || message.group_id || (message.message_type !== undefined && message.message_type !== 1)) {
            return;
        }
        const rawId = message.message_id == null ? undefined : String(message.message_id);
        if (rawId && rt.seen.includes(rawId))
            return;
        const messageId = rawId ?? randomUUID();
        const items = message.item_list ?? [];
        const text = items.filter(item => item.type === 1).map(item => item.text_item?.text).join('\n').trim();
        const attachments = items.flatMap(item => {
            if (item.type === 2)
                return ['图片'];
            if (item.type === 3)
                return ['语音'];
            if (item.type === 4)
                return [item.file_item?.file_name || '文件'];
            if (item.type === 5)
                return ['视频'];
            return item.type === 1 ? [] : ['其他消息'];
        });
        if (sender === rt.auth.ownerId)
            rt.ownerContext = contextToken;
        if (this.deps.store && (text || attachments.length)) {
            this.deps.store.recordMessage({
                bindingEpoch: rt.bindingEpoch,
                peerId: sender,
                id: messageId,
                direction: 'inbound',
                source: sender === rt.auth.ownerId ? '绑定微信账号' : '微信联系人',
                status: 'received',
                text,
                attachments,
            });
        }
        const config = this.deps.accounts.get(rt.accountId);
        if (!config?.enabled)
            return;
        if (config.routing.mode === 'inbox') {
            if (rawId)
                rt.seen.push(rawId);
            if (!text && !attachments.length)
                return;
            const binding = this.activeBindings().find(item => item.epoch === rt.bindingEpoch);
            if (binding && sender === binding.auth.ownerId) {
                this.deps.deliverToInbox?.(binding, text, contextToken, messageId, attachments);
            }
            else {
                await this.deliverReply(rt.accountId, sender, contextToken, '当前使用插件收件箱，请通过绑定微信账号发送消息。').catch(() => { });
            }
            return;
        }
        const content = await admitWeixinMessage(this.deps.ctx, message, signal);
        if (rawId)
            rt.seen.push(rawId);
        if (content.length === 0)
            return;
        await this.deps.router.routeInbound({
            accountId: rt.accountId,
            bindingEpoch: rt.bindingEpoch,
            peerId: sender,
            messageId,
            contextToken,
            text,
            content,
            attachments,
        });
    }
    async stopPolling(accountId) {
        const rt = this.runtime.get(accountId);
        if (!rt)
            return;
        rt.abort?.abort();
        await rt.pollTask?.catch(() => { });
        rt.abort = undefined;
        rt.pollTask = undefined;
    }
    async close() {
        this.bindSession?.abort.abort();
        await this.bindSession?.task?.catch(() => { });
        await Promise.allSettled([...this.runtime.keys()].map(id => this.stopPolling(id)));
        await Promise.allSettled([...this.runtime.values()].map(rt => rt.outboundQueue));
    }
}
