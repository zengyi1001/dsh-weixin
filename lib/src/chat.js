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
import { DEFAULT_ROLE_ID, readRoleSelection, roleNameKey, writeRoleSelection } from './settings.js';
import { registerWeixinTools } from './tools.js';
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
export async function runChats(ctx, auth, signal, options, settings) {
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
    };
    const byConversation = new Map();
    const bySession = new Map();
    const opening = new Map();
    const outgoing = new Map();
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
        const contextToken = chat.pending.get(message.id);
        if (contextToken) {
            active.contextToken = contextToken;
            chat.pending.delete(message.id);
            if (!active.typing) {
                active.typing = new AbortController();
                void showTyping(chat.sender, contextToken, active.typing.signal);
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
    });
    const detach = ctx.on('session/event', (session, event) => {
        const chat = bySession.get(session.id);
        if (!chat || signal.aborted)
            return;
        switch (event.type) {
            case 'turn/start':
                chat.turn = { number: event.data.turn };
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
                const text = (success ? turn.text?.trim() : '这条消息未能处理，请检查 DSH 的模型设置后重试。');
                if (text) {
                    deliver(chat.sender, contextToken, text, turn.role, turn.scheduled);
                }
                break;
            }
        }
    });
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
                },
            }));
            Object.assign(state, patch);
        });
        saving = write.catch(() => { });
        return write;
    }
    function deliver(sender, token, text, role, scheduled = false) {
        const previous = outgoing.get(sender) ?? Promise.resolve();
        const delivery = previous.then(async () => {
            const current = role && !scheduled
                ? await readRoleSelection(ctx, auth, sender).catch(() => role.id)
                : role?.id;
            const labeled = role && (scheduled || current !== role.id) ? `【${role.name}】\n${text}` : text;
            for (const chunk of splitText(labeled))
                await sendText(auth, sender, chunk, token, signal);
        }).catch(() => {
            if (!signal.aborted)
                ctx.logger.warn('dsh-weixin: Weixin reply delivery failed');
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
        const content = await admitWeixinMessage(ctx, message, signal);
        if (content.length === 0)
            return;
        const role = getRole(await readRoleSelection(ctx, auth, sender));
        const chat = await openChat(sender, role.id);
        signal.throwIfAborted();
        if (chat.pending.size >= 20) {
            void deliver(sender, contextToken, '待处理消息较多，请稍后重试。', role);
        }
        else {
            const messageId = randomUUID();
            chat.pending.set(messageId, contextToken);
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
            registerWeixinTools(agentCtx, agent, auth, destination, signal, isOwner, options.ownerWorkspace, options.ownerScheduledPush, () => bySession.get(agent.id)?.turn?.scheduled === true);
            if (isOwner) {
                interaction.install(agentCtx, agent, () => {
                    const target = destination();
                    const role = bySession.get(agent.id)?.turn?.role ?? getRole(roleId);
                    return target ? (text, requestSignal) => sendText(auth, target.to, role.id === DEFAULT_ROLE_ID ? text : `【${role.name}】\n${text}`, target.contextToken, requestSignal) : undefined;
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
