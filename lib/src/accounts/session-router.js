import { createHash, randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { channelWorkspace, restrictWeixinAgent } from '../chat.js';
const MAX_PENDING_PER_SESSION = 20;
const MAX_SEEN_IDS = 4000;
const FAILURE_NOTICE_DEDUPE_MS = 15_000;
const RESUME_OWNERSHIP_RETRY_MS = [100, 250, 500];
const TURN_FAILED = '这条消息未能处理，请检查 DSH 的模型设置后重试。';
const PINNED_SESSION_MISSING = '指定的 DSH 会话已不存在，这条消息未能投递。请在 DSH Web 的「微信 ClawBot → 会话设置」中重新选择目标会话，然后重发。';
const PINNED_SESSION_ARCHIVED = '指定的 DSH 会话已归档。请在「微信 ClawBot → 会话设置」中重新选择目标会话，或在 DSH 中取消归档，然后重发。';
const AUTO_SESSION_ARCHIVED = '当前 DSH 会话已归档。请重发消息，微信会开启新的独立会话。';
const WEIXIN_RESTRICTED_PRESET = 'dsh-weixin-restricted';
const CLAWBOT_PROMPT_SECTION = 'dsh-weixin:instructions';
const CLAWBOT_SYSTEM_PROMPT = [
    '你是通过微信与用户对话的 DeepSeek Harness ClawBot。',
    '用用户使用的语言回答。自我介绍时说明你的身份和当前会话能够完成的事。',
    '只使用这次请求实际提供的工具。需要业务数据或执行操作时，根据用户意图选择可用工具。',
    '以用户当前请求为主。实时信息以工具取得的来源与时间为准。',
].join('\n');
function isSessionArchived(ctx, sessionId, header) {
    if (header?.archived === true)
        return true;
    const registry = ctx.get('workspaceRegistry');
    return registry?.archivedSessionIds?.includes(sessionId) === true;
}
function toTimestamp(value) {
    if (typeof value === 'number' && Number.isFinite(value))
        return value;
    if (typeof value === 'string') {
        const parsed = Date.parse(value);
        if (Number.isFinite(parsed))
            return parsed;
    }
    return 0;
}
function workspaceLabel(cwd) {
    if (!cwd || !cwd.trim())
        return '默认工作区';
    const cleaned = cwd.trim().replace(/[\\/]+$/u, '');
    return basename(cleaned) || cleaned;
}
function extractTitleFromEvents(events) {
    if (!events?.length)
        return undefined;
    let explicitTitle;
    let firstUserText;
    for (const event of events) {
        const raw = event;
        if (raw.type === 'session/title') {
            const candidate = typeof raw.data?.title === 'string'
                ? raw.data.title
                : typeof raw.data?.text === 'string'
                    ? raw.data.text
                    : undefined;
            if (candidate?.trim())
                explicitTitle = candidate.trim();
        }
        else if (!firstUserText && raw.type === 'user/message') {
            const content = (raw.data?.content ?? raw.data?.message?.content);
            if (Array.isArray(content)) {
                const text = content
                    .filter(block => block?.type === 'text' && typeof block.text === 'string')
                    .map(block => block.text.trim())
                    .join(' ')
                    .replace(/\s+/gu, ' ')
                    .trim();
                if (text)
                    firstUserText = Array.from(text).slice(0, 36).join('') + (Array.from(text).length > 36 ? '…' : '');
            }
        }
    }
    return explicitTitle ?? firstUserText;
}
function readProjectedTitle(ctx, header, liveSession) {
    try {
        if (liveSession) {
            const projections = ctx.get('sessionProjections');
            const projected = projections?.snapshot?.(liveSession, ['title'])?.values?.title;
            if (typeof projected === 'string' && projected.trim())
                return projected.trim();
        }
        const cache = ctx.get('sessionProjectionCache');
        const cached = cache?.cachedSnapshot?.(header, ['title'])?.values?.title
            ?? cache?.cachedPredecessorTitle?.(header)?.values?.title;
        if (typeof cached === 'string' && cached.trim())
            return cached.trim();
    }
    catch {
        // Fall back to reading events directly.
    }
    return undefined;
}
export async function listSelectableSessions(ctx, query = '') {
    const persistence = ctx.get('sessionPersistence');
    const items = [];
    const seen = new Set();
    if (typeof persistence?.list === 'function') {
        try {
            const snapshots = await persistence.list();
            const candidates = [];
            for (const snap of snapshots ?? []) {
                const header = snap?.header;
                if (!header)
                    continue;
                const sessionId = typeof header.id === 'string' ? header.id : '';
                if (!sessionId || seen.has(sessionId) || isSessionArchived(ctx, sessionId, header))
                    continue;
                if (header.origin === 'subagent')
                    continue;
                seen.add(sessionId);
                const updatedAt = toTimestamp(header.updatedAt) || toTimestamp(header.createdAt);
                const active = Boolean(ctx.agents?.get?.(sessionId));
                candidates.push({ sessionId, header, updatedAt, active });
            }
            candidates.sort((a, b) => Number(b.active) - Number(a.active) || b.updatedAt - a.updatedAt);
            for (const entry of candidates.slice(0, 80)) {
                const { sessionId, header, updatedAt, active } = entry;
                const cwd = typeof header.cwd === 'string' && header.cwd.trim() ? header.cwd.trim() : undefined;
                const workspace = workspaceLabel(cwd);
                const live = ctx.agents?.get?.(sessionId);
                let title = (typeof header.title === 'string' && header.title.trim())
                    || (typeof header.name === 'string' && header.name.trim())
                    || readProjectedTitle(ctx, header, live?.session)
                    || undefined;
                if (!title) {
                    if (live) {
                        title = extractTitleFromEvents(live.session.snapshotEvents());
                    }
                    else if (typeof persistence.open === 'function') {
                        try {
                            const reader = await persistence.open(sessionId, 'read');
                            try {
                                const { events } = await reader.read(0, 128);
                                title = extractTitleFromEvents(events);
                            }
                            finally {
                                await reader.close();
                            }
                        }
                        catch {
                            // Ignore unreadable cold session title.
                        }
                    }
                }
                items.push({
                    sessionId,
                    workspace,
                    title: title || '未命名会话',
                    ...(cwd ? { cwd } : {}),
                    updatedAt,
                    active,
                });
            }
        }
        catch {
            // Fall through with whatever sessions are discoverable.
        }
    }
    const normalized = query.trim().toLowerCase();
    const filtered = normalized
        ? items.filter(item => item.title.toLowerCase().includes(normalized)
            || item.workspace.toLowerCase().includes(normalized)
            || (item.cwd?.toLowerCase().includes(normalized) ?? false))
        : items;
    return filtered.slice(0, 80);
}
function isOwnedWriteHandleError(error) {
    const message = error instanceof Error ? error.message : String(error);
    return message.includes('already owned by an active write handle') || message.includes('SessionAlreadyOwnedError');
}
function isMissingSessionError(error, sessionId) {
    if (typeof error !== 'object' || error === null)
        return false;
    const failure = error;
    if (typeof failure.sessionId === 'string' && failure.sessionId !== sessionId)
        return false;
    return failure.name === 'SessionPersistenceNotFoundError' || failure.code === 'session/not-found'
        || (typeof failure.message === 'string' && failure.message.includes(`session "${sessionId}" not found`));
}
function isArchivedError(error) {
    const message = error instanceof Error ? error.message : String(error);
    const name = error instanceof Error ? error.name : '';
    return /archived/iu.test(message) || /archived/iu.test(name);
}
function prefixContentWithSender(content, label) {
    const prefix = `[微信 · ${label}] `;
    const copy = content.map(block => ({ ...block }));
    const firstText = copy.find(block => block.type === 'text' && typeof block.text === 'string');
    if (firstText) {
        firstText.text = `${prefix}${firstText.text}`;
        return copy;
    }
    return [{ type: 'text', text: prefix.trimEnd() }, ...copy];
}
export class WeixinSessionRouter {
    deps;
    seen = new Set();
    seenOrder = [];
    autoSessions = new Map();
    managed = new Map();
    opening = new Map();
    pendingBySession = new Map();
    activeBySession = new Map();
    sessionQueues = new Map();
    failureNoticeAt = new Map();
    accountActiveTurns = new Map();
    accountIdleWaiters = new Map();
    consumerTools = new WeakMap();
    detachers = [];
    constructor(deps) {
        this.deps = deps;
        this.attachHostListeners();
    }
    attachHostListeners() {
        const { ctx } = this.deps;
        this.detachers.push(ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
            const pending = this.pendingBySession.get(agent.id)?.get(message.id);
            if (!pending)
                return;
            this.pendingBySession.get(agent.id)?.delete(message.id);
            const active = {
                ...pending,
                turn,
                messageId: message.id,
            };
            this.activeBySession.set(agent.id, active);
            this.incrementActiveTurn(pending.accountId);
            if (this.deps.showTyping) {
                active.typing = new AbortController();
                void this.deps.showTyping(pending.accountId, pending.peerId, pending.contextToken, active.typing.signal).catch(() => { });
            }
        }));
        this.detachers.push(ctx.on('agent/inbox/discarded', ({ agent, message }) => {
            const pending = this.pendingBySession.get(agent.id);
            const turn = pending?.get(message.id);
            pending?.delete(message.id);
            if (turn && !this.deps.signal.aborted && isSessionArchived(ctx, agent.id, agent.session.header)) {
                void this.notifyFailureOnce(turn.accountId, turn.peerId, turn.contextToken, 'archive_discarded', turn.targetMode === 'pinned' ? PINNED_SESSION_ARCHIVED : AUTO_SESSION_ARCHIVED);
            }
        }));
        this.detachers.push(ctx.on('session/event', (session, event) => {
            if (this.deps.signal.aborted)
                return;
            const active = this.activeBySession.get(session.id);
            if (!active)
                return;
            switch (event.type) {
                case 'assistant/message': {
                    if (event.data.turn !== active.turn || event.data.interrupted)
                        break;
                    active.text = event.data.message.content
                        .flatMap(block => block.type === 'text' ? [block.text] : [])
                        .join('');
                    break;
                }
                case 'turn/end': {
                    if (event.data.turn !== active.turn)
                        break;
                    active.typing?.abort();
                    this.activeBySession.delete(session.id);
                    const reason = event.data.reason;
                    const success = reason.kind === 'completed' || reason.kind === 'max-tokens';
                    const missingPinnedSession = active.targetMode === 'pinned' && reason.kind === 'error'
                        && isMissingSessionError(reason.error, session.id);
                    const archived = !success && (isSessionArchived(ctx, session.id, session.header)
                        || (reason.kind === 'error' && isArchivedError(reason.error)));
                    let replyText = success ? active.text?.trim() : TURN_FAILED;
                    if (archived)
                        replyText = active.targetMode === 'pinned' ? PINNED_SESSION_ARCHIVED : AUTO_SESSION_ARCHIVED;
                    else if (missingPinnedSession)
                        replyText = PINNED_SESSION_MISSING;
                    const finish = () => this.decrementActiveTurn(active.accountId);
                    if (replyText) {
                        void this.deps.deliverReply({
                            accountId: active.accountId,
                            peerId: active.peerId,
                            contextToken: active.contextToken,
                            text: replyText,
                            requestId: active.requestId,
                            sessionId: session.id,
                        }).catch(() => { }).finally(finish);
                    }
                    else {
                        finish();
                    }
                    break;
                }
            }
        }));
    }
    isAccountTurnActive(accountId) {
        return (this.accountActiveTurns.get(accountId) ?? 0) > 0;
    }
    currentWeixinSource(agent) {
        const turn = this.activeBySession.get(agent.id);
        if (turn && this.deps.ctx.agents.get(agent.id) === agent) {
            return { weixinUserId: turn.peerId, bindingEpoch: turn.bindingEpoch, messageId: turn.messageId };
        }
    }
    isBoundPushSession(accountId, weixinUserId, sessionId) {
        const config = this.deps.accounts.get(accountId);
        if (!config?.enabled)
            return false;
        const { ctx } = this.deps;
        const agent = ctx.agents.get(sessionId);
        if (!agent || isSessionArchived(ctx, sessionId, agent.session.header))
            return false;
        const routing = config.routing;
        if (routing.mode === 'pinned')
            return routing.allowPinnedSession && routing.pinnedSessionId === sessionId;
        if (routing.mode !== 'auto')
            return false;
        const key = this.autoSessionKey(accountId, weixinUserId);
        return (this.deps.autoSessionIdStore?.get(key) ?? this.autoSessions.get(key)) === sessionId;
    }
    waitForAccountTurnIdle(accountId, signal) {
        if (!this.isAccountTurnActive(accountId))
            return Promise.resolve();
        return new Promise((resolve, reject) => {
            let waiters = this.accountIdleWaiters.get(accountId);
            if (!waiters) {
                waiters = new Set();
                this.accountIdleWaiters.set(accountId, waiters);
            }
            const onIdle = () => {
                signal?.removeEventListener('abort', onAbort);
                resolve();
            };
            const onAbort = () => {
                waiters?.delete(onIdle);
                reject(signal?.reason);
            };
            waiters.add(onIdle);
            if (signal) {
                if (signal.aborted)
                    onAbort();
                else
                    signal.addEventListener('abort', onAbort, { once: true });
            }
        });
    }
    incrementActiveTurn(accountId) {
        this.accountActiveTurns.set(accountId, (this.accountActiveTurns.get(accountId) ?? 0) + 1);
    }
    decrementActiveTurn(accountId) {
        const next = Math.max(0, (this.accountActiveTurns.get(accountId) ?? 1) - 1);
        if (next === 0) {
            this.accountActiveTurns.delete(accountId);
            const waiters = this.accountIdleWaiters.get(accountId);
            if (waiters) {
                this.accountIdleWaiters.delete(accountId);
                for (const resolve of waiters)
                    resolve();
            }
        }
        else {
            this.accountActiveTurns.set(accountId, next);
        }
    }
    rememberSeen(key) {
        if (this.seen.has(key))
            return false;
        this.seen.add(key);
        this.seenOrder.push(key);
        while (this.seenOrder.length > MAX_SEEN_IDS) {
            const oldest = this.seenOrder.shift();
            if (oldest)
                this.seen.delete(oldest);
        }
        return true;
    }
    async notifyFailureOnce(accountId, peerId, contextToken, reason, text) {
        const key = JSON.stringify([accountId, peerId, reason]);
        const now = Date.now();
        const previous = this.failureNoticeAt.get(key) ?? 0;
        if (now - previous < FAILURE_NOTICE_DEDUPE_MS)
            return;
        this.failureNoticeAt.set(key, now);
        await this.deps.deliverReply({ accountId, peerId, contextToken, text }).catch(() => { });
    }
    async routeInbound(input) {
        // L1: 账号门控与幂等去重
        const config = this.deps.accounts.get(input.accountId);
        if (!config || !config.enabled) {
            return { outcome: 'ignored', reason: 'account_disabled' };
        }
        const dedupeKey = `${input.accountId}:${input.peerId}:${input.messageId}`;
        if (!this.rememberSeen(dedupeKey)) {
            return { outcome: 'ignored', reason: 'duplicate' };
        }
        // L2: 目标会话解析与显式准入校验
        let targetMode = config.routing.mode;
        let fallback = false;
        let session;
        if (targetMode === 'pinned') {
            if (!config.routing.allowPinnedSession || !config.routing.pinnedSessionId) {
                await this.notifyFailureOnce(input.accountId, input.peerId, input.contextToken, 'pinned_not_allowed', '当前未开启指定会话投递。请在 DSH Web 的「微信 ClawBot → 会话设置」中选择目标会话并保存，然后重发。');
                return { outcome: 'rejected', reason: 'pinned_not_allowed' };
            }
            try {
                session = await this.openPinnedSession(config.routing.pinnedSessionId);
            }
            catch (error) {
                if (this.deps.signal.aborted)
                    return { outcome: 'ignored', reason: 'router_stopped' };
                const missing = isMissingSessionError(error, config.routing.pinnedSessionId);
                const reason = missing ? 'pinned_missing' : isArchivedError(error) ? 'pinned_archived' : 'pinned_unavailable';
                if (config.routing.onPinnedUnavailable === 'fallback_auto') {
                    fallback = true;
                    targetMode = 'auto';
                    await this.notifyFailureOnce(input.accountId, input.peerId, input.contextToken, `${reason}:fallback`, '指定的目标会话当前不可用，已自动切换到独立微信会话继续处理。');
                }
                else {
                    await this.notifyFailureOnce(input.accountId, input.peerId, input.contextToken, reason, reason === 'pinned_archived' ? PINNED_SESSION_ARCHIVED : missing ? PINNED_SESSION_MISSING
                        : '指定的 DSH 会话当前不可用。请在「微信 ClawBot → 会话设置」中检查或重新选择目标会话。');
                    return { outcome: 'rejected', reason };
                }
            }
        }
        if (!session) {
            session = await this.openAutoSession(input.accountId, input.peerId);
        }
        const sessionId = session.sessionId;
        const pendingMap = this.ensurePendingMap(sessionId);
        if (pendingMap.size >= MAX_PENDING_PER_SESSION) {
            await this.notifyFailureOnce(input.accountId, input.peerId, input.contextToken, `queue_full:${sessionId}`, '当前会话待处理消息较多，请稍后再试。');
            return { outcome: 'rejected', reason: 'queue_full', sessionId };
        }
        // L3 & L4: 目标会话严格 FIFO 排队（不支持插队）+ 回合归属登记
        const shouldAttribute = targetMode === 'pinned' && this.deps.accounts.countAccountsPinnedTo(sessionId) > 1;
        const content = [
            ...(shouldAttribute ? prefixContentWithSender(input.content, config.label) : input.content),
            { type: 'text', text: `[微信消息来源] weixinUserId=${JSON.stringify(input.peerId)}` },
        ];
        const requestId = randomUUID();
        const userMessageId = requestId;
        this.deps.store?.putRoute({
            bindingEpoch: input.bindingEpoch,
            peerId: input.peerId,
            messageId: input.messageId,
            requestId,
            interactionId: sessionId,
            userText: '',
            decision: targetMode === 'pinned' ? 'pinned-session' : 'auto-session',
            strategy: fallback ? 'pinned-fallback' : targetMode,
            outcome: 'queued',
        });
        const previous = this.sessionQueues.get(sessionId) ?? Promise.resolve();
        const enqueued = previous.catch(() => { }).then(async () => {
            if (this.deps.signal.aborted)
                return;
            pendingMap.set(userMessageId, {
                targetMode,
                accountId: input.accountId,
                bindingEpoch: input.bindingEpoch,
                peerId: input.peerId,
                contextToken: input.contextToken,
                requestId,
            });
            try {
                session.handle.agent.followup({
                    id: userMessageId,
                    role: 'user',
                    content,
                    source: { kind: 'user' },
                });
            }
            catch (error) {
                pendingMap.delete(userMessageId);
                throw error;
            }
        }).finally(() => {
            if (this.sessionQueues.get(sessionId) === enqueued)
                this.sessionQueues.delete(sessionId);
        });
        this.sessionQueues.set(sessionId, enqueued);
        await enqueued;
        return { outcome: 'queued', sessionId, mode: targetMode, ...(fallback ? { fallback: true } : {}) };
    }
    ensurePendingMap(sessionId) {
        let map = this.pendingBySession.get(sessionId);
        if (!map) {
            map = new Map();
            this.pendingBySession.set(sessionId, map);
        }
        return map;
    }
    openPinnedSession(sessionId) {
        const { ctx } = this.deps;
        if (isSessionArchived(ctx, sessionId))
            return Promise.reject(new Error('Pinned session is archived'));
        const existing = this.managed.get(sessionId);
        if (existing && ctx.agents.get(sessionId) === existing.handle.agent) {
            if (isSessionArchived(ctx, sessionId, existing.handle.agent.session.header)) {
                return Promise.reject(new Error('Pinned session is archived'));
            }
            return Promise.resolve(existing);
        }
        if (existing)
            this.managed.delete(sessionId);
        const inflight = this.opening.get(sessionId);
        if (inflight)
            return inflight;
        const task = this.attachPinnedSession(sessionId).finally(() => this.opening.delete(sessionId));
        this.opening.set(sessionId, task);
        return task;
    }
    async attachPinnedSession(sessionId) {
        const { ctx, signal } = this.deps;
        let lastError;
        for (let attempt = 0; attempt <= RESUME_OWNERSHIP_RETRY_MS.length; attempt++) {
            const live = ctx.agents.get(sessionId);
            if (isSessionArchived(ctx, sessionId, live?.session.header))
                throw new Error('Pinned session is archived');
            if (live) {
                const entry = { sessionId, handle: { agent: live, dispose: async () => { } }, kind: 'pinned' };
                this.managed.set(sessionId, entry);
                return entry;
            }
            try {
                const handle = await ctx.agents.resume({
                    resumeSessionId: sessionId,
                    agentOptions: ctx.agentDefaultModel.currentSelection(),
                    signal,
                });
                if (isSessionArchived(ctx, sessionId, handle.agent.session.header)) {
                    await handle.dispose().catch(() => { });
                    throw new Error('Pinned session is archived');
                }
                const entry = { sessionId, handle, kind: 'pinned' };
                this.managed.set(sessionId, entry);
                return entry;
            }
            catch (error) {
                lastError = error;
                if (attempt < RESUME_OWNERSHIP_RETRY_MS.length && isOwnedWriteHandleError(error)) {
                    await sleep(RESUME_OWNERSHIP_RETRY_MS[attempt], undefined, { signal });
                    continue;
                }
                throw error;
            }
        }
        throw lastError;
    }
    autoSessionKey(accountId, peerId) {
        return createHash('sha256').update(JSON.stringify(['auto-v1', accountId, peerId])).digest('hex');
    }
    openAutoSession(accountId, peerId) {
        const key = this.autoSessionKey(accountId, peerId);
        const savedId = this.deps.autoSessionIdStore?.get(key) ?? this.autoSessions.get(key);
        if (savedId) {
            const existing = this.managed.get(savedId);
            if (existing && !isSessionArchived(this.deps.ctx, savedId, existing.handle.agent.session.header)) {
                return Promise.resolve(existing);
            }
        }
        const openKey = `auto:${key}`;
        const inflight = this.opening.get(openKey);
        if (inflight)
            return inflight;
        const task = this.attachAutoSession(accountId, key, savedId).finally(() => this.opening.delete(openKey));
        this.opening.set(openKey, task);
        return task;
    }
    async attachAutoSession(accountId, mappingKey, existingId) {
        const { ctx, signal } = this.deps;
        const cwd = await (this.deps.workspaceDir ? this.deps.workspaceDir() : channelWorkspace());
        const selection = ctx.agentDefaultModel.currentSelection();
        const setup = (agentCtx, agent) => {
            if (agentCtx.systemPrompt) {
                agentCtx.systemPrompt.section({
                    name: CLAWBOT_PROMPT_SECTION,
                    order: -1100,
                    text: CLAWBOT_SYSTEM_PROMPT,
                    complete: true,
                    interpolate: false,
                });
                agentCtx.systemPrompt.suppressRuntimeContext?.();
            }
            if (this.deps.installAgentTools) {
                const installed = this.deps.installAgentTools(accountId, agentCtx, () => {
                    const active = this.activeBySession.get(agent.id);
                    return active?.accountId === accountId;
                });
                if (installed) {
                    this.consumerTools.set(agent, installed.has);
                    agentCtx.effect?.(() => () => {
                        if (this.consumerTools.get(agent) === installed.has)
                            this.consumerTools.delete(agent);
                        installed.dispose();
                    }, 'dsh-weixin: remove account business tools');
                }
            }
        };
        let handle;
        let detach;
        let sessionId = existingId;
        if (sessionId && !isSessionArchived(ctx, sessionId)) {
            const live = ctx.agents.get(sessionId);
            if (live) {
                if (!isSessionArchived(ctx, sessionId, live.session.header)) {
                    restrictWeixinAgent(live, true);
                    handle = { agent: live, dispose: async () => { } };
                }
            }
            else {
                try {
                    handle = await ctx.agents.resume({
                        resumeSessionId: sessionId,
                        agentOptions: selection,
                        setup,
                        signal,
                    });
                    if (isSessionArchived(ctx, sessionId, handle.agent.session.header)) {
                        await handle.dispose().catch(() => { });
                        handle = undefined;
                    }
                }
                catch (error) {
                    if (!isMissingSessionError(error, sessionId) && !isArchivedError(error))
                        throw error;
                }
            }
        }
        if (!handle) {
            sessionId = randomUUID();
            handle = await ctx.agents.create({
                sessionId: sessionId,
                meta: { cwd, agentPreset: WEIXIN_RESTRICTED_PRESET },
                agentOptions: selection,
                setup,
                signal,
            });
            this.autoSessions.set(mappingKey, sessionId);
            await this.deps.autoSessionIdStore?.set(mappingKey, sessionId);
        }
        const entry = { sessionId: handle.agent.id, handle, kind: 'auto', detach };
        this.managed.set(entry.sessionId, entry);
        return entry;
    }
    async clearAccount(accountId) {
        for (const [sessionId, pending] of this.pendingBySession.entries()) {
            for (const [msgId, item] of pending.entries()) {
                if (item.accountId === accountId)
                    pending.delete(msgId);
            }
            if (pending.size === 0)
                this.pendingBySession.delete(sessionId);
        }
        for (const [sessionId, active] of this.activeBySession.entries()) {
            if (active.accountId === accountId) {
                active.typing?.abort();
                this.activeBySession.delete(sessionId);
            }
        }
        this.accountActiveTurns.delete(accountId);
        const waiters = this.accountIdleWaiters.get(accountId);
        if (waiters) {
            this.accountIdleWaiters.delete(accountId);
            for (const resolve of waiters)
                resolve();
        }
    }
    async dispose() {
        for (const detach of this.detachers)
            detach();
        this.detachers.length = 0;
        for (const active of this.activeBySession.values())
            active.typing?.abort();
        this.activeBySession.clear();
        this.pendingBySession.clear();
        await Promise.allSettled([...this.managed.values()].flatMap(item => [
            item.handle.dispose(),
            item.detach?.(),
        ]));
        this.managed.clear();
    }
}
