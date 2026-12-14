import { buildForkSeed, SessionLogOffset } from '@deepseek-ai/dsh-session';
import { createMessage } from '@deepseek-ai/dsh-llm';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { chmod, mkdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { ExpiredCredentialError, getUpdates, sendText, sendTyping, typingTicket } from './ilink.js';
import { admitWeixinMessage } from './attachments.js';
import { sendAttachment } from './media.js';
import { OwnerInteraction } from './owner.js';
import { DEFAULT_ROLE_ID } from './settings.js';
import { registerWeixinTools } from './tools.js';
import { BuiltinInboxConsumer } from './channel/builtin.js';
import { ChannelError } from './channel/delivery.js';
import { recordDirectSend } from './channel/message-history.js';
import { clawbotCapability } from './clawbot-capability.js';
const PEER_CONTEXT_MAX_AGE = 24 * 60 * 60_000;
const MAX_PEER_CONTEXTS = 2000;
const TURN_FAILED = '这条消息未能处理，请检查 DSH 的模型设置后重试。';
const CLAWBOT_PROMPT_SECTION = 'dsh-weixin:instructions';
const isolatedPromptSessions = new WeakSet();
const CLAWBOT_SYSTEM_PROMPT = [
    '你是通过微信与用户对话的 DeepSeek Harness ClawBot。',
    '用用户使用的语言回答。自我介绍时说明你的身份和当前会话能够完成的事。',
    '只使用这次请求实际提供的工具。需要业务数据或执行操作时，根据用户意图选择可用工具。',
    '如果用户询问能做什么，根据当前实际提供的工具介绍可以完成的任务和必要的确认步骤。',
    '以用户当前请求为主。会话历史中的工具说明和业务流程属于当时的上下文。',
    '实时信息以工具取得的来源与时间为准。如果工具调用被用户拒绝，等用户再次提出请求再尝试。',
].join('\n');
export const ALLOWED_WEIXIN_TOOLS = new Set([
    'weixin_send_document', 'weixin_ask_owner', 'weixin_schedule_report',
    'weixin_read_workspace_text', 'weixin_create_workspace_text', 'weixin_send_workspace_file',
]);
const WEIXIN_RESTRICTED_PRESET = 'dsh-weixin-restricted';
const restrictedAgents = new WeakSet();
const consumerTools = new WeakMap();
export function restrictWeixinAgent(agent, allowTargetedSend = false) {
    if (restrictedAgents.has(agent))
        return;
    restrictedAgents.add(agent);
    agent.ctx.tools.restrict({ allow: allowTargetedSend ? ['weixin_send'] : [] });
    agent.ctx.tools.guard(exec => exec.agent === agent && !(allowTargetedSend && exec.name === 'weixin_send')
        && !ALLOWED_WEIXIN_TOOLS.has(exec.name) && !consumerTools.get(agent)?.(exec.name)
        ? { reason: 'This session is limited to Weixin channel tools' }
        : undefined);
}
/** Remove inherited system nodes from the model surface while retaining the original session log. */
function isolatePreviousSystemMessages(session, turn, step) {
    if (isolatedPromptSessions.has(session) || !session.surface?.systemNodes)
        return;
    const updates = [];
    for (const { seq, isEmpty } of session.surface.systemNodes) {
        if (isEmpty)
            continue;
        const event = session.eventAt(seq);
        if (event?.type !== 'system/message')
            continue;
        const { source } = event.data.message;
        if (source.complete && source.sections?.every(section => section.name === CLAWBOT_PROMPT_SECTION))
            continue;
        const message = createMessage({ role: 'system', content: [], source: { kind: 'system-prompt', sections: [] } });
        updates.push(['system/message', { turn, step, message }, {
                surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq],
            }]);
    }
    if (updates.length)
        session.append(updates);
    isolatedPromptSessions.add(session);
}
export async function channelWorkspace() {
    const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh');
    const directory = resolve(dshHome, 'weixin', 'workspace');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);
    return realpath(directory);
}
function accountKey(auth) {
    const account = createHash('sha256').update(auth.botId || auth.token).digest('hex');
    return `dsh-weixin/account-${account}`;
}
function ownerBinding(auth) {
    return createHash('sha256').update(JSON.stringify([auth.ownerId, auth.token])).digest('hex');
}
export async function ownerDestination(ctx, auth) {
    if (!auth.ownerId)
        return undefined;
    const record = await ctx.credentials.readRecord(accountKey(auth));
    const saved = record?.kind === 'grant' ? record.payload : undefined;
    return saved?.ownerBinding === ownerBinding(auth) && saved.ownerContext ? { to: auth.ownerId, contextToken: saved.ownerContext } : undefined;
}
export async function runChats(ctx, auth, signal, options, routing) {
    const routeInbound = typeof routing === 'function' ? routing : routing?.routeInbound;
    const installAgentTools = typeof routing === 'function' ? undefined : routing?.installAgentTools;
    const inboxOptions = await (typeof routing === 'function' ? undefined : routing?.builtinInbox);
    signal.throwIfAborted();
    const channelCwd = await channelWorkspace();
    const key = accountKey(auth);
    const record = await ctx.credentials.readRecord(key);
    const saved = record?.kind === 'grant' ? record.payload : undefined;
    const state = {
        cursor: saved?.cursor ?? '',
        sessions: Object.assign(Object.create(null), saved?.sessions),
        aliases: Object.assign(Object.create(null), saved?.aliases),
        seen: saved?.seen ?? [],
        ownerContext: auth.ownerId && saved?.ownerBinding === ownerBinding(auth) ? saved.ownerContext : undefined,
        inboxContexts: inboxOptions ? { epoch: inboxOptions.bindingEpoch,
            peers: keepPeerContexts(saved?.inboxContexts?.epoch === inboxOptions.bindingEpoch ? saved.inboxContexts.peers : {}) }
            : saved?.inboxContexts,
    };
    const byConversation = new Map();
    const bySession = new Map();
    const opening = new Map();
    const outgoing = new Map();
    const handoffs = new Map();
    let saving = Promise.resolve();
    const interaction = new OwnerInteraction(signal);
    const detachSchedule = ctx.on('schedule/resolve-agent', async (sessionId, next) => {
        const owner = auth.ownerId;
        if (!options.ownerScheduledPush || !owner)
            return next();
        const target = state.aliases?.[sessionId] ?? sessionId;
        if (channelMode()?.mode === 'exclusive' || state.sessions[sessionKey(owner)] !== target)
            return next();
        signal.throwIfAborted();
        if (!state.ownerContext)
            throw new Error('The Weixin scheduled-message session is not ready');
        const chat = await openChat(owner);
        return chat.handle.agent;
    }, { prepend: true });
    const detachClaimed = ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
        const chat = bySession.get(agent.id);
        const active = chat?.turn;
        if (!chat || active?.number !== turn)
            return;
        const pending = chat.pending.get(message.id);
        if (pending) {
            active.contextToken = pending.contextToken;
            active.requestId = pending.requestId;
            active.messageId = message.id;
            active.revision = pending.revision;
            chat.pending.delete(message.id);
            if (!active.typing) {
                active.typing = new AbortController();
                void showTyping(chat.sender, pending.contextToken, active.typing.signal);
            }
        }
        else if (options.ownerScheduledPush && chat.sender === auth.ownerId
            && message.source.kind === 'schedule') {
            active.contextToken = state.ownerContext;
            active.scheduled = true;
            active.revision = channelMode()?.modeRevision;
            active.nativeScheduleReminder ||= message.content.some(block => block.type === 'text'
                && /^\[SCHEDULE REMINDER(?: BATCH)?\](?:\n|$)/u.test(block.text));
        }
        if (active.contextToken)
            agent.model.select(ctx.agentDefaultModel.currentSelection());
    });
    const detachDiscarded = ctx.on('agent/inbox/discarded', ({ agent, message }) => {
        bySession.get(agent.id)?.pending.delete(message.id);
        handoffs.get(message.id)?.reject(new Error('The DSH session discarded the Weixin message'));
    });
    const detach = ctx.on('session/event', (session, event) => {
        const chat = bySession.get(session.id);
        if (!chat || signal.aborted)
            return;
        switch (event.type) {
            case 'turn/start':
                chat.turn = { number: event.data.turn };
                break;
            case 'user/message':
                if (handoffs.has(event.data.id))
                    queueMicrotask(() => {
                        void flushSessionEvents().catch(error => handoffs.get(event.data.id)?.reject(error));
                    });
                break;
            case 'assistant/message': {
                const turn = chat.turn;
                if (turn?.number !== event.data.turn || !turn.contextToken || event.data.interrupted)
                    break;
                turn.text = event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('');
                break;
            }
            case 'turn/end': {
                const turn = chat.turn;
                if (turn?.number !== event.data.turn)
                    break;
                turn.typing?.abort();
                chat.turn = undefined;
                if (!turn.contextToken)
                    break;
                const { contextToken } = turn;
                const success = ['completed', 'max-tokens'].includes(event.data.reason.kind);
                const text = success ? turn.text?.trim() : TURN_FAILED;
                const handoff = turn.messageId && handoffs.get(turn.messageId);
                if (handoff) {
                    void (async () => {
                        await flushSessionEvents();
                        if (text)
                            await deliver(chat.sender, contextToken, text, false, turn.requestId, turn.revision);
                    })().then(handoff.resolve, handoff.reject);
                }
                else if (text && !(turn.scheduled && inboxOptions)
                    && !(turn.nativeScheduleReminder && ctx.bail('weixin/schedule-result-forwarding'))) {
                    void deliver(chat.sender, contextToken, text, turn.scheduled, turn.requestId, turn.revision).catch(() => { });
                }
                break;
            }
        }
    });
    const builtinInbox = inboxOptions
        ? new BuiltinInboxConsumer(inboxOptions.store, inboxOptions.bindingEpoch, signal, handoffClawbot)
        : undefined;
    let backoff = 1000;
    let requestTimeout = 40_000;
    try {
        while (!signal.aborted) {
            try {
                const updates = await getUpdates(auth, state.cursor, requestTimeout, signal);
                const previousCursor = state.cursor;
                for (const message of updates.msgs ?? []) {
                    signal.throwIfAborted();
                    await enqueue(message);
                }
                const seen = state.seen.slice(-2000);
                const cursor = updates.get_updates_buf ?? previousCursor;
                if (cursor !== previousCursor || (updates.msgs?.length ?? 0) > 0) {
                    await persist(() => ({ cursor, seen }));
                }
                if (updates.longpolling_timeout_ms && updates.longpolling_timeout_ms > 0) {
                    requestTimeout = Math.min(updates.longpolling_timeout_ms + 5000, 120_000);
                }
                backoff = 1000;
            }
            catch (error) {
                if (signal.aborted)
                    break;
                if (error instanceof ExpiredCredentialError)
                    throw error;
                if (backoff === 1000)
                    ctx.logger.warn('dsh-weixin: Weixin message polling or dispatch failed; retrying');
                await sleep(backoff, undefined, { signal });
                backoff = Math.min(backoff * 2, 30_000);
            }
        }
    }
    finally {
        builtinInbox?.close();
        await builtinInbox?.settle();
        detach();
        detachClaimed();
        detachDiscarded();
        detachSchedule();
        await Promise.allSettled(opening.values());
        await Promise.allSettled([
            ...[...byConversation.values()].flatMap(chat => [chat.handle.dispose(), chat.detach?.()]),
            ...outgoing.values(), saving,
        ]);
    }
    function persist(change) {
        const write = saving.then(async () => {
            const patch = change();
            const next = { ...state, ...patch };
            await ctx.credentials.modifyRecord(key, async () => ({
                kind: 'grant', payload: {
                    cursor: next.cursor, sessions: { ...next.sessions }, aliases: { ...next.aliases }, seen: [...next.seen],
                    ...(next.ownerContext ? { ownerContext: next.ownerContext, ownerBinding: ownerBinding(auth) } : {}),
                    ...(next.inboxContexts ? { inboxContexts: { epoch: next.inboxContexts.epoch, peers: { ...next.inboxContexts.peers } } } : {}),
                },
            }));
            Object.assign(state, patch);
        });
        saving = write.catch(() => { });
        return write;
    }
    function channelMode() {
        return inboxOptions?.store.modeSettings(inboxOptions.bindingEpoch);
    }
    function normalAt(revision) {
        const current = channelMode();
        return !current || (current.mode === 'normal' && (revision === undefined || current.modeRevision === revision));
    }
    function deliver(sender, token, text, scheduled = false, requestId, revision = channelMode()?.modeRevision) {
        const source = scheduled ? '定时任务 · 微信 ClawBot' : '微信 ClawBot';
        const previous = outgoing.get(sender) ?? Promise.resolve();
        const delivery = previous.catch(() => { }).then(async () => {
            const chunks = splitText(text);
            let index = 0;
            let lastAccepted;
            let allAccepted = true;
            for (const chunk of chunks) {
                if (!normalAt(revision))
                    return;
                if (requestId && inboxOptions?.delivery) {
                    const receipt = inboxOptions.delivery.submit({
                        auth, bindingEpoch: inboxOptions.bindingEpoch, consumerId: clawbotCapability.consumerId, peerId: sender,
                        key: `clawbot:${requestId}:${index++}`, content: { text: chunk }, signal, retryIfUnsent: true, source, businessId: scheduled ? 'dsh-weixin/push' : clawbotCapability.consumerId, requestId,
                        authorize: () => {
                            signal.throwIfAborted();
                            if (!normalAt(revision)) {
                                throw new ChannelError('permission_denied', '微信消息已切换为独占接收。');
                            }
                        }, destination: async () => ({ to: sender, contextToken: token }),
                    });
                    const sent = await inboxOptions.delivery.completed(receipt.deliveryId);
                    if (sent?.status === 'accepted')
                        lastAccepted = sent.deliveryId;
                    else
                        allAccepted = false;
                    if (sent?.status === 'blocked') {
                        throw new Error('Weixin did not accept the queued ClawBot reply');
                    }
                }
                else
                    await recordDirectSend(inboxOptions, { peerId: sender, source, businessId: scheduled ? 'dsh-weixin/push' : clawbotCapability.consumerId, text: chunk, requestId }, () => sendText(auth, sender, chunk, token, signal));
            }
            if (requestId && inboxOptions && allAccepted && lastAccepted) {
                inboxOptions.store.noteRouteReply(inboxOptions.bindingEpoch, sender, requestId, text, false, lastAccepted);
            }
        }).catch(() => {
            if (!signal.aborted)
                ctx.logger.warn('dsh-weixin: Weixin reply delivery failed');
            if (requestId)
                throw new Error('Failed to queue the ClawBot reply');
        }).finally(() => {
            if (outgoing.get(sender) === delivery)
                outgoing.delete(sender);
        });
        outgoing.set(sender, delivery);
        return delivery;
    }
    async function showTyping(to, contextToken, turnSignal) {
        const active = AbortSignal.any([signal, turnSignal]);
        let ticket;
        try {
            ticket = await typingTicket(auth, to, contextToken, active);
            if (!ticket)
                return;
            while (!active.aborted) {
                await sendTyping(auth, to, ticket, true, active);
                await sleep(5000, undefined, { signal: active });
            }
        }
        catch { /* Typing does not affect message delivery. */ }
        finally {
            if (ticket && !signal.aborted)
                await sendTyping(auth, to, ticket, false, signal).catch(() => { });
        }
    }
    async function enqueue(message) {
        const sender = message.from_user_id;
        const contextToken = message.context_token;
        if (!sender || !contextToken || message.group_id || (message.message_type !== undefined && message.message_type !== 1))
            return;
        const id = message.message_id == null ? undefined : String(message.message_id);
        if (id && state.seen.includes(id))
            return;
        const items = message.item_list ?? [];
        const text = items.filter(item => item.type === 1).map(item => item.text_item?.text).join('\n').trim();
        const messageId = id ?? randomUUID();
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
        const scope = inboxOptions ? { bindingEpoch: inboxOptions.bindingEpoch, peerId: sender, messageId } : undefined;
        if (scope && (text || attachments.length))
            inboxOptions.store.recordMessage({
                ...scope, id: messageId, direction: 'inbound', source: sender === auth.ownerId ? '绑定微信账号' : '微信联系人',
                status: 'received', text, attachments,
            });
        const controlRequestId = `control:${messageId}`;
        const media = items.some(item => item.type !== 1);
        async function forwardExclusive() {
            if (!inboxOptions?.store.exclusiveAccess(inboxOptions.bindingEpoch))
                return false;
            if (sender === auth.ownerId && (text || media)) {
                await routeInbound?.(text, contextToken, messageId, { media, mediaNames: attachments });
            }
            if (id)
                state.seen.push(id);
            return true;
        }
        if (sender === auth.ownerId)
            state.ownerContext = contextToken;
        if (await forwardExclusive())
            return;
        if (sender === auth.ownerId) {
            if (text && interaction.answer(text)) {
                if (scope)
                    inboxOptions.store.putRoute({ ...scope, userText: '', decision: 'approval',
                        strategy: 'control', outcome: 'handled', requestId: controlRequestId });
                if (id)
                    state.seen.push(id);
                return;
            }
        }
        const conversationId = clawbotConversationId(sender);
        if (await forwardExclusive())
            return;
        if (id && inboxOptions?.store.hasInbound({ bindingEpoch: inboxOptions.bindingEpoch, peerId: sender, messageId: id })) {
            state.seen.push(id);
            return;
        }
        const content = await admitWeixinMessage(ctx, message, signal);
        if (await forwardExclusive())
            return;
        if (scope && (text || attachments.length))
            inboxOptions.store.putRoute({
                ...scope, userText: '', decision: 'default', strategy: sender === auth.ownerId ? 'agent' : 'contact', outcome: 'selected',
            });
        if (content.length === 0) {
            inboxOptions?.store.linkClawbotRoute(inboxOptions.bindingEpoch, sender, messageId, '', conversationId, 'rejected');
            return;
        }
        if (builtinInbox && inboxOptions) {
            const contexts = state.inboxContexts;
            const current = contexts.peers[sender];
            if (current?.token !== contextToken || Date.now() - current.updatedAt >= PEER_CONTEXT_MAX_AGE / 2) {
                await persist(() => ({ inboxContexts: { epoch: inboxOptions.bindingEpoch,
                        peers: keepPeerContexts({ ...contexts.peers, [sender]: { token: contextToken, updatedAt: Date.now() } }) } }));
            }
            if (await forwardExclusive())
                return;
            signal.throwIfAborted();
            if (!builtinInbox.enqueue({ peerId: sender, messageId, conversationId, roleId: DEFAULT_ROLE_ID, content })) {
                inboxOptions.store.linkClawbotRoute(inboxOptions.bindingEpoch, sender, messageId, '', conversationId, 'rejected');
                void deliver(sender, contextToken, '待处理消息较多，请稍后重试。');
            }
            if (id)
                state.seen.push(id);
            return;
        }
        const chat = await openChat(sender);
        signal.throwIfAborted();
        if (chat.pending.size >= 20) {
            void deliver(sender, contextToken, '待处理消息较多，请稍后重试。');
        }
        else {
            const messageId = randomUUID();
            chat.pending.set(messageId, { contextToken, revision: channelMode()?.modeRevision });
            try {
                chat.handle.agent.followup({ id: messageId, role: 'user', content, source: { kind: 'user' } });
            }
            catch (error) {
                chat.pending.delete(messageId);
                throw error;
            }
        }
        if (id)
            state.seen.push(id);
    }
    async function flushSessionEvents() {
        const persistence = ctx.get('sessionPersistence');
        await persistence?.flush?.();
    }
    async function handoffClawbot(request, claimSignal) {
        claimSignal.throwIfAborted();
        const revision = channelMode()?.modeRevision;
        if (!normalAt(revision))
            return;
        const context = state.inboxContexts?.peers[request.peerId];
        if (!context || Date.now() - context.updatedAt >= PEER_CONTEXT_MAX_AGE)
            throw new Error('The Weixin reply context is unavailable');
        if (request.conversationId !== clawbotConversationId(request.peerId)) {
            await deliver(request.peerId, context.token, '这条消息的工作区已变更，请重新发送。', false, request.requestId, revision);
            return;
        }
        const chat = await openChat(request.peerId);
        if (!normalAt(revision))
            return;
        const agent = chat.handle.agent;
        const messageId = request.requestId;
        if (chat.turn?.messageId !== messageId) {
            const savedTurn = findClawbotTurn(agent.session?.snapshotEvents() ?? [], messageId);
            if (savedTurn) {
                await flushSessionEvents();
                claimSignal.throwIfAborted();
                const text = !savedTurn.complete ? '上一条消息在 DSH 中断前未完成，请重新发送。' : savedTurn.text;
                if (text)
                    await deliver(request.peerId, context.token, text, false, request.requestId, revision);
                return;
            }
        }
        const wait = new AbortController();
        try {
            const committed = new Promise((resolve, reject) => handoffs.set(messageId, { resolve, reject }));
            if (!chat.pending.has(messageId) && chat.turn?.messageId !== messageId) {
                if (chat.pending.size >= 20)
                    throw new Error('The ClawBot session inbox is full');
                chat.pending.set(messageId, { contextToken: context.token, requestId: request.requestId, revision });
                try {
                    agent.followup({ id: messageId, role: 'user', content: request.content, source: { kind: 'user' } });
                }
                catch (error) {
                    chat.pending.delete(messageId);
                    throw error;
                }
            }
            await Promise.race([committed, sleep(10 * 60_000, undefined, { signal: AbortSignal.any([claimSignal, wait.signal]) })
                    .then(() => { throw new Error('The DSH session has not completed the Weixin message'); })]);
        }
        finally {
            wait.abort();
            handoffs.delete(messageId);
        }
    }
    function sessionKey(sender) {
        return sender === auth.ownerId && options.ownerInteractions
            ? `owner-${createHash('sha256').update(JSON.stringify(['private-session-v1', sender, options.ownerWorkspace])).digest('hex')}`
            : sender;
    }
    function clawbotConversationId(sender) {
        return createHash('sha256').update(JSON.stringify([
            clawbotCapability.targetId, inboxOptions?.bindingEpoch, sessionKey(sender),
        ])).digest('hex');
    }
    function openChat(sender) {
        signal.throwIfAborted();
        const mappingKey = sessionKey(sender);
        const current = byConversation.get(mappingKey);
        if (current)
            return Promise.resolve(current);
        const pending = opening.get(mappingKey);
        if (pending)
            return pending;
        const entry = attachChat(sender, mappingKey).finally(() => opening.delete(mappingKey));
        opening.set(mappingKey, entry);
        return entry;
    }
    async function attachChat(sender, mappingKey) {
        const existing = state.sessions[mappingKey];
        const selection = ctx.agentDefaultModel.currentSelection();
        const isVerifiedOwner = sender === auth.ownerId;
        const isOwner = isVerifiedOwner && options.ownerInteractions;
        function setup(agentCtx, agent) {
            agentCtx.systemPrompt.section({
                name: CLAWBOT_PROMPT_SECTION,
                order: -1100,
                text: CLAWBOT_SYSTEM_PROMPT,
                complete: true,
                interpolate: false,
            });
            agentCtx.systemPrompt.suppressRuntimeContext?.();
            agentCtx.systemPrompt.context({
                name: 'dsh-weixin:local-clock', order: 90, required: true, interpolate: false,
                text: () => {
                    const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
                    const time = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'short', timeZone }).format(new Date());
                    return `DSH 主机当前日期和时间：${time}（${timeZone}）。询问其他地点时以该地点时区为准。`;
                },
            });
            // A system surface replacement must be admitted after the Session opens this step.
            agentCtx.on('agent/request', async ({ agent: requesting, turn, step, signal: requestSignal }, next) => {
                const config = await next();
                if (requesting === agent && !requestSignal.aborted)
                    isolatePreviousSystemMessages(agent.session, turn, step);
                return config;
            });
            if (isVerifiedOwner && installAgentTools) {
                const installed = installAgentTools(agentCtx, () => {
                    const turn = bySession.get(agent.id)?.turn;
                    return Boolean(turn?.contextToken && !turn.scheduled && normalAt(turn.revision));
                });
                if (installed) {
                    consumerTools.set(agent, installed.has);
                    agentCtx.effect(() => () => {
                        if (consumerTools.get(agent) === installed.has)
                            consumerTools.delete(agent);
                        installed.dispose();
                    }, 'dsh-weixin: remove business tools');
                }
            }
            const destination = () => {
                const turn = bySession.get(agent.id)?.turn;
                const token = turn?.contextToken;
                return token && !(turn?.scheduled && inboxOptions) && normalAt(turn?.revision) ? { to: sender, contextToken: token } : undefined;
            };
            registerWeixinTools(agentCtx, agent, auth, destination, signal, isOwner, options.ownerWorkspace, options.ownerScheduledPush, () => bySession.get(agent.id)?.turn?.scheduled === true, inboxOptions ? async (target, file, toolSignal, callId) => {
                const turn = bySession.get(agent.id)?.turn;
                const requestId = turn?.requestId;
                const revision = turn?.revision;
                const source = turn?.scheduled ? '定时任务 · 微信 ClawBot' : '微信 ClawBot';
                const authorize = () => {
                    if (!normalAt(revision))
                        throw new ChannelError('permission_denied', '微信通道设置已变更。');
                };
                authorize();
                const queue = inboxOptions.delivery;
                if (!requestId || !queue) {
                    await recordDirectSend(inboxOptions, { peerId: sender, source, businessId: turn?.scheduled ? 'dsh-weixin/push' : clawbotCapability.consumerId, attachments: [file.name] }, () => sendAttachment(auth, target, file, toolSignal, authorize));
                    return true;
                }
                const key = createHash('sha256').update(JSON.stringify(['clawbot-file', requestId, callId])).digest('hex');
                const receipt = queue.submit({
                    auth, bindingEpoch: inboxOptions.bindingEpoch, consumerId: clawbotCapability.consumerId, peerId: sender,
                    key, content: { file }, signal: toolSignal, retryIfUnsent: true, source, businessId: turn?.scheduled ? 'dsh-weixin/push' : clawbotCapability.consumerId, requestId, destination: async () => target,
                    authorize: () => {
                        toolSignal.throwIfAborted();
                        if (!normalAt(revision) || target.to !== sender || bySession.get(agent.id)?.turn?.requestId !== requestId) {
                            throw new ChannelError('binding_changed', '微信会话已变更。');
                        }
                    },
                });
                if ((await queue.completed(receipt.deliveryId))?.status !== 'accepted')
                    throw new Error('Weixin did not accept the file');
                inboxOptions.store.noteRouteReply(inboxOptions.bindingEpoch, sender, requestId, undefined, true, receipt.deliveryId);
                return true;
            } : undefined);
            if (isVerifiedOwner) {
                interaction.install(agentCtx, agent, () => {
                    const target = destination();
                    const turn = bySession.get(agent.id)?.turn;
                    if (!target || !turn)
                        return undefined;
                    return (text, requestSignal) => {
                        if (!normalAt(turn.revision))
                            throw new ChannelError('permission_denied', '微信通道设置已变更。');
                        return recordDirectSend(inboxOptions, { peerId: target.to, source: '微信 ClawBot', businessId: clawbotCapability.consumerId, text, requestId: turn.requestId }, () => sendText(auth, target.to, text, target.contextToken, requestSignal));
                    };
                });
            }
        }
        let handle;
        let detach;
        const legacySeed = existing ? await readForkSeed(ctx, existing, signal) : undefined;
        if (existing) {
            if (!legacySeed) {
                const live = ctx.agents.get(existing);
                if (live) {
                    restrictWeixinAgent(live);
                    const fiber = live.ctx.plugin({ name: 'dsh-weixin-session-attachment', apply: agentCtx => setup(agentCtx, live) });
                    try {
                        await fiber;
                        signal.throwIfAborted();
                        detach = () => fiber.dispose();
                    }
                    catch (error) {
                        await fiber.dispose().catch(() => { });
                        throw error;
                    }
                    handle = { agent: live, dispose: async () => { } };
                }
                else {
                    try {
                        handle = await ctx.agents.resume({ resumeSessionId: existing, agentOptions: selection, setup, signal });
                    }
                    catch (error) {
                        if (!(error instanceof Error && error.name === 'SessionPersistenceNotFoundError'))
                            throw error;
                    }
                }
            }
        }
        if (!handle) {
            const sessionId = randomUUID();
            const seed = legacySeed?.seed;
            handle = await ctx.agents.create({
                sessionId,
                meta: {
                    cwd: channelCwd,
                    agentPreset: WEIXIN_RESTRICTED_PRESET,
                    ...(seed && legacySeed ? { isSeeded: true, parentSession: legacySeed.sessionId } : {}),
                },
                ...(seed ? { seed: seed.events, inheritedEventCount: seed.inheritedEventCount,
                    parentSource: { sessionId: legacySeed.sessionId, endSeq: seed.inheritedEventCount } } : {}),
                agentOptions: selection, setup, signal,
            });
            try {
                const persistence = ctx.get('sessionPersistence');
                if (typeof persistence?.flush === 'function')
                    await persistence.flush();
                await persist(() => {
                    const sessions = Object.assign(Object.create(null), state.sessions);
                    sessions[mappingKey] = sessionId;
                    if (!legacySeed)
                        return { sessions };
                    const aliases = Object.assign(Object.create(null), state.aliases);
                    for (const [alias, target] of Object.entries(aliases)) {
                        if (target === legacySeed.sessionId)
                            aliases[alias] = sessionId;
                    }
                    aliases[legacySeed.sessionId] = sessionId;
                    return { sessions, aliases };
                });
            }
            catch (error) {
                await handle.dispose();
                throw error;
            }
        }
        const chat = { sender, handle, detach, pending: new Map() };
        byConversation.set(mappingKey, chat);
        bySession.set(handle.agent.id, chat);
        return chat;
    }
}
function keepPeerContexts(peers) {
    const cutoff = Date.now() - PEER_CONTEXT_MAX_AGE;
    const entries = Object.entries(peers).filter(([, value]) => value && typeof value.token === 'string' && value.updatedAt > cutoff)
        .sort((left, right) => left[1].updatedAt - right[1].updatedAt).slice(-MAX_PEER_CONTEXTS);
    return Object.assign(Object.create(null), Object.fromEntries(entries));
}
function findClawbotTurn(events, messageId) {
    let matches = false;
    let text;
    for (const event of events) {
        if (event.type === 'turn/start') {
            if (matches)
                return { complete: false, success: false };
            text = undefined;
        }
        else if (event.type === 'user/message' && event.data.id === messageId) {
            matches = true;
        }
        else if (matches && event.type === 'assistant/message' && !event.data.interrupted) {
            text = event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('').trim();
        }
        else if (matches && event.type === 'turn/end') {
            const success = ['completed', 'max-tokens'].includes(event.data.reason.kind);
            return { complete: true, success, text: success ? text : TURN_FAILED };
        }
    }
    return matches ? { complete: false, success: false } : undefined;
}
async function readForkSeed(ctx, id, signal) {
    const live = ctx.agents.get(id);
    if (live) {
        if (live.session.header.cwd)
            return undefined;
        const events = live.session.snapshotEvents();
        return { sessionId: id, ...(events.length > 0 ? { seed: makeForkSeed(events) } : {}) };
    }
    const persistence = ctx.get('sessionPersistence');
    if (typeof persistence?.open !== 'function')
        return undefined;
    let reader;
    try {
        reader = await persistence.open(id, 'read', { signal });
    }
    catch (error) {
        if (error instanceof Error && error.name === 'SessionPersistenceNotFoundError')
            return undefined;
        throw error;
    }
    try {
        if (reader.header.cwd)
            return undefined;
        const { events } = await reader.read(undefined, undefined, { signal });
        signal.throwIfAborted();
        return { sessionId: id, ...(events.length > 0 ? { seed: makeForkSeed(events) } : {}) };
    }
    finally {
        await reader.close();
    }
}
function makeForkSeed(events) {
    const boundary = events.at(-1).seq;
    return { events: buildForkSeed(events, boundary), inheritedEventCount: SessionLogOffset(boundary + 1) };
}
function* splitText(text) {
    const characters = Array.from(text);
    for (let start = 0; start < characters.length; start += 2000) {
        yield characters.slice(start, start + 2000).join('');
    }
}
