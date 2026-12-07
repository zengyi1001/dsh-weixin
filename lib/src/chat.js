import { SessionLogOffset } from '@deepseek-ai/dsh-session';
import { buildForkSeed } from '@deepseek-ai/dsh-session/fork';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { chmod, mkdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { ExpiredCredentialError, getUpdates, sendText, sendTyping, typingTicket } from './ilink.js';
import { admitWeixinMessage } from './attachments.js';
import { OwnerInteraction } from './owner.js';
import { showsRoleAttribution, splitRoleAttribution } from './role-attribution.js';
import { DEFAULT_ROLE_ID, readRoleSelection, roleNameKey, writeRoleSelection } from './settings.js';
import { registerWeixinTools } from './tools.js';
import { BuiltinInboxConsumer } from './channel/builtin.js';
import { ChannelError } from './channel/delivery.js';
import { clawbotCapability } from './clawbot-capability.js';
const PEER_CONTEXT_MAX_AGE = 24 * 60 * 60_000;
const MAX_PEER_CONTEXTS = 2000;
const TURN_FAILED = '这条消息未能处理，请检查 DSH 的模型设置后重试。';
export const ALLOWED_WEIXIN_TOOLS = new Set([
    'weixin_send_document', 'weixin_ask_owner', 'weixin_schedule_report',
    'weixin_read_workspace_text', 'weixin_create_workspace_text', 'weixin_send_workspace_file',
]);
const WEIXIN_RESTRICTED_PRESET = 'dsh-weixin-restricted';
const restrictedAgents = new WeakSet();
export function restrictWeixinAgent(agent) {
    if (restrictedAgents.has(agent))
        return;
    restrictedAgents.add(agent);
    agent.ctx.tools.restrict({ allow: [] });
    agent.ctx.tools.guard(exec => exec.agent === agent && !ALLOWED_WEIXIN_TOOLS.has(exec.name)
        ? { reason: 'This session is limited to Weixin channel tools' }
        : undefined);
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
export async function runChats(ctx, auth, signal, options, settings, routing) {
    const routeInbound = typeof routing === 'function' ? routing : routing?.routeInbound;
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
        const role = settings.roles.find(({ id }) => state.sessions[sessionKey(owner, id)] === target);
        if (!role)
            return next();
        signal.throwIfAborted();
        if (!state.ownerContext)
            throw new Error('The Weixin scheduled-message session is not ready');
        const chat = await openChat(owner, role.id);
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
        }
        if (active.contextToken && !active.role) {
            active.role = getRole(chat.roleId);
            // DSH captures the model selection immediately after claiming the input.
            agent.model.select(active.role.model ?? ctx.agentDefaultModel.currentSelection());
        }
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
                            await deliver(chat.sender, contextToken, text, success ? turn.role : undefined, false, turn.requestId);
                    })().then(handoff.resolve, handoff.reject);
                }
                else if (text) {
                    void deliver(chat.sender, contextToken, text, success ? turn.role : undefined, turn.scheduled, turn.requestId).catch(() => { });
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
    function deliver(sender, token, text, role, scheduled = false, requestId) {
        const previous = outgoing.get(sender) ?? Promise.resolve();
        const delivery = previous.catch(() => { }).then(async () => {
            const attributed = role && (scheduled || showsRoleAttribution(role, settings.roles.length));
            const chunks = attributed ? splitRoleAttribution(role.name, text) : splitText(text);
            let index = 0;
            for (const chunk of chunks) {
                if (requestId && inboxOptions?.delivery) {
                    const receipt = inboxOptions.delivery.submit({
                        auth, bindingEpoch: inboxOptions.bindingEpoch, consumerId: clawbotCapability.consumerId, peerId: sender,
                        key: `clawbot:${requestId}:${index++}`, content: { text: chunk }, signal, retryIfUnsent: true,
                        authorize: () => signal.throwIfAborted(), destination: async () => ({ to: sender, contextToken: token }),
                    });
                    if ((await inboxOptions.delivery.completed(receipt.deliveryId))?.status === 'blocked') {
                        throw new Error('Weixin did not accept the queued ClawBot reply');
                    }
                }
                else
                    await sendText(auth, sender, chunk, token, signal);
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
        if (sender === auth.ownerId) {
            state.ownerContext = contextToken;
            if (text && interaction.answer(text)) {
                if (id)
                    state.seen.push(id);
                return;
            }
        }
        if (items.every(item => item.type === 1) && await handleRoleCommand(sender, contextToken, text)) {
            if (id)
                state.seen.push(id);
            return;
        }
        if (sender === auth.ownerId && text && items.every(item => item.type === 1)
            && await routeInbound?.(text, contextToken, id)) {
            if (id)
                state.seen.push(id);
            return;
        }
        if (id && inboxOptions?.store.hasInbound({ bindingEpoch: inboxOptions.bindingEpoch, peerId: sender, messageId: id })) {
            state.seen.push(id);
            return;
        }
        const content = await admitWeixinMessage(ctx, message, signal);
        if (content.length === 0)
            return;
        const role = getRole(await readRoleSelection(ctx, auth, sender));
        if (builtinInbox && inboxOptions) {
            const contexts = state.inboxContexts;
            const current = contexts.peers[sender];
            if (current?.token !== contextToken || Date.now() - current.updatedAt >= PEER_CONTEXT_MAX_AGE / 2) {
                await persist(() => ({ inboxContexts: { epoch: inboxOptions.bindingEpoch,
                        peers: keepPeerContexts({ ...contexts.peers, [sender]: { token: contextToken, updatedAt: Date.now() } }) } }));
            }
            signal.throwIfAborted();
            const conversationId = clawbotConversationId(sender, role.id);
            if (!builtinInbox.enqueue({ peerId: sender, messageId: id ?? randomUUID(), conversationId, roleId: role.id, content })) {
                void deliver(sender, contextToken, '待处理消息较多，请稍后重试。');
            }
            if (id)
                state.seen.push(id);
            return;
        }
        const chat = await openChat(sender, role.id);
        signal.throwIfAborted();
        if (chat.pending.size >= 20) {
            void deliver(sender, contextToken, '待处理消息较多，请稍后重试。');
        }
        else {
            const messageId = randomUUID();
            chat.pending.set(messageId, { contextToken });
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
        const context = state.inboxContexts?.peers[request.peerId];
        if (!context || Date.now() - context.updatedAt >= PEER_CONTEXT_MAX_AGE)
            throw new Error('The Weixin reply context is unavailable');
        const roleId = getRole(request.roleId).id;
        if (request.conversationId !== clawbotConversationId(request.peerId, roleId)) {
            await deliver(request.peerId, context.token, '这条消息的角色或工作区已变更，请重新发送。', undefined, false, request.requestId);
            return;
        }
        const chat = await openChat(request.peerId, roleId);
        const agent = chat.handle.agent;
        const messageId = request.requestId;
        if (chat.turn?.messageId !== messageId) {
            const savedTurn = findClawbotTurn(agent.session?.snapshotEvents() ?? [], messageId);
            if (savedTurn) {
                await flushSessionEvents();
                claimSignal.throwIfAborted();
                const text = !savedTurn.complete ? '上一条消息在 DSH 中断前未完成，请重新发送。' : savedTurn.text;
                if (text)
                    await deliver(request.peerId, context.token, text, savedTurn.success ? getRole(request.roleId) : undefined, false, request.requestId);
                return;
            }
        }
        const wait = new AbortController();
        try {
            const committed = new Promise((resolve, reject) => handoffs.set(messageId, { resolve, reject }));
            if (!chat.pending.has(messageId) && chat.turn?.messageId !== messageId) {
                if (chat.pending.size >= 20)
                    throw new Error('The ClawBot session inbox is full');
                chat.pending.set(messageId, { contextToken: context.token, requestId: request.requestId });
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
    function getRole(id) {
        return settings.role(id) ?? settings.role(DEFAULT_ROLE_ID);
    }
    async function handleRoleCommand(sender, token, text) {
        const command = /^\/(roles|role|use)(?=\s|$)([\s\S]*)$/u.exec(text);
        if (!command)
            return false;
        const [, name, rest] = command;
        const argument = rest.trim();
        let reply;
        if (name === 'use') {
            const role = argument && settings.roles.find(item => roleNameKey(item.name) === roleNameKey(argument));
            if (role) {
                await writeRoleSelection(ctx, auth, sender, role.id);
                reply = `已切换到「${role.name}」。后续消息会发送到这个角色。`;
            }
            else {
                reply = argument ? '找不到这个角色。发送 /roles 查看可用角色。' : '切换角色请发送 /use 角色名。';
            }
        }
        else if (argument) {
            reply = `请直接发送 /${name}。`;
        }
        else {
            const current = getRole(await readRoleSelection(ctx, auth, sender));
            reply = name === 'role'
                ? `当前角色是「${current.name}」。发送 /roles 查看角色。`
                : ['可用角色', ...settings.roles.map(role => `• ${role.name}${role.id === current.id ? '（当前）' : ''}`),
                    '', '发送 /use 角色名 可以切换。'].join('\n');
        }
        await deliver(sender, token, reply);
        return true;
    }
    function sessionKey(sender, roleId) {
        const senderKey = sender === auth.ownerId && options.ownerInteractions
            ? `owner-${createHash('sha256').update(JSON.stringify(['private-session-v1', sender, options.ownerWorkspace])).digest('hex')}`
            : sender;
        // The built-in role keeps the exact keys used before role support.
        return roleId === DEFAULT_ROLE_ID ? senderKey
            : `role-${createHash('sha256').update(JSON.stringify([senderKey, roleId])).digest('hex')}`;
    }
    function clawbotConversationId(sender, roleId) {
        return createHash('sha256').update(JSON.stringify([
            clawbotCapability.targetId, inboxOptions?.bindingEpoch, sessionKey(sender, roleId),
        ])).digest('hex');
    }
    function openChat(sender, roleId) {
        signal.throwIfAborted();
        const mappingKey = sessionKey(sender, roleId);
        const current = byConversation.get(mappingKey);
        if (current)
            return Promise.resolve(current);
        const pending = opening.get(mappingKey);
        if (pending)
            return pending;
        const entry = attachChat(sender, roleId, mappingKey).finally(() => opening.delete(mappingKey));
        opening.set(mappingKey, entry);
        return entry;
    }
    async function attachChat(sender, roleId, mappingKey) {
        const existing = state.sessions[mappingKey];
        const selection = getRole(roleId).model ?? ctx.agentDefaultModel.currentSelection();
        const isOwner = sender === auth.ownerId && options.ownerInteractions;
        function setup(agentCtx, agent) {
            agentCtx.systemPrompt.section({
                name: 'dsh-weixin:instructions',
                order: -1100,
                text: () => bySession.get(agent.id)?.turn?.role?.prompt ?? '',
                interpolate: false,
            });
            const destination = () => {
                const token = bySession.get(agent.id)?.turn?.contextToken;
                return token ? { to: sender, contextToken: token } : undefined;
            };
            registerWeixinTools(agentCtx, agent, auth, destination, signal, isOwner, options.ownerWorkspace, options.ownerScheduledPush, () => bySession.get(agent.id)?.turn?.scheduled === true, inboxOptions?.delivery ? async (target, file, toolSignal, callId) => {
                const requestId = bySession.get(agent.id)?.turn?.requestId;
                if (!requestId)
                    return false;
                const key = createHash('sha256').update(JSON.stringify(['clawbot-file', requestId, callId])).digest('hex');
                const queue = inboxOptions.delivery;
                const receipt = queue.submit({
                    auth, bindingEpoch: inboxOptions.bindingEpoch, consumerId: clawbotCapability.consumerId, peerId: sender,
                    key, content: { file }, signal: toolSignal, retryIfUnsent: true, destination: async () => target,
                    authorize: () => {
                        toolSignal.throwIfAborted();
                        if (target.to !== sender || bySession.get(agent.id)?.turn?.requestId !== requestId) {
                            throw new ChannelError('binding_changed', '微信会话已变更。');
                        }
                    },
                });
                if ((await queue.completed(receipt.deliveryId))?.status !== 'accepted')
                    throw new Error('Weixin did not accept the file');
                return true;
            } : undefined);
            if (isOwner) {
                interaction.install(agentCtx, agent, () => {
                    const target = destination();
                    return target ? (text, requestSignal) => sendText(auth, target.to, text, target.contextToken, requestSignal) : undefined;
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
        const chat = { sender, roleId, handle, detach, pending: new Map() };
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
