import { h } from '@deepseek-ai/satori-element';
import { randomUUID } from 'node:crypto';
import { sendProgress, sendTyping, typingTicket } from '../ilink.js';
const TYPING_DELAY_MS = 600;
const TYPING_RENEW_MS = 5_000;
const MAX_TYPING_MS = 120_000;
const TOOL_NAME_MAX_CHARS = 128;
function messageId(activity) {
    const referrer = activity.trigger?.referrer;
    if (!referrer || typeof referrer !== 'object')
        return undefined;
    const id = referrer.messageId;
    return typeof id === 'string' && id ? id : undefined;
}
function safeToolName(name) {
    const value = name?.trim().replace(/[\r\n\u0000-\u001f]/gu, '').slice(0, TOOL_NAME_MAX_CHARS);
    return value || 'tool';
}
function resultStatus(status) {
    if (status === 'done')
        return 'completed';
    if (status === 'error')
        return 'failed';
    return 'unknown';
}
/** Attach Weixin typing and tool-call lifecycle notifications to native DSH activity. */
export function installActivity(ctx, botId, auth, getToken, enabledProgress = true, errorNotices = false) {
    let debug = false;
    const commands = ctx.on('im/message', async ({ message, source, reply }, next) => {
        if (message.chat.bot !== botId || message.sender.self || message.sender.id !== auth.ownerId ||
            message.chat.ref.type !== 'direct' || message.chat.ref.id !== auth.ownerId || !source.writable ||
            !message.referrer?.approvalText)
            return next();
        const text = message.text.trim();
        if (text === '/toggle-debug') {
            debug = !debug;
            await reply(h.text(debug ? '已开启耗时统计。再次发送 /toggle-debug 可关闭。' : '已关闭耗时统计。'));
        }
        else if (/^\/echo(?:\s|$)/u.test(text)) {
            const echo = text.slice(5).trim();
            await reply(h.text([echo, `微信消息到达 DSH 用时约 ${Math.max(0, Date.now() - message.time)} 毫秒。`].filter(Boolean).join('\n')));
        }
        else
            return next();
        return { kind: 'handled', by: 'weixin-diagnostics' };
    }, { prepend: true });
    const runs = new Map();
    const latestByChat = new Map();
    const imClaimedTurns = new Set();
    const otherTurns = new Set();
    let disposed = false;
    let cached;
    const stopTyping = (run) => {
        if (run.timer)
            clearTimeout(run.timer);
        run.timer = undefined;
        run.typing?.abort();
        run.typing = undefined;
    };
    const deactivateTyping = (run) => {
        stopTyping(run);
        if (!run.ticket || !run.contextToken)
            return;
        const ticket = run.ticket;
        run.ticket = undefined;
        const controller = new AbortController();
        void sendTyping(auth, run.chatId, ticket, false, controller.signal).catch(() => { });
    };
    const finish = (run) => {
        if (run.ended)
            return;
        run.ended = true;
        deactivateTyping(run);
        if (runs.get(run.key) === run)
            runs.delete(run.key);
        if (latestByChat.get(run.chatId) === run.runId)
            latestByChat.delete(run.chatId);
        void run.chain.finally(() => {
            run.abort.abort();
        });
    };
    const startTyping = async (run) => {
        if (disposed || run.ended || run.abort.signal.aborted || !run.contextToken)
            return;
        const controller = new AbortController();
        run.typing = controller;
        try {
            run.ticket = cached && Date.now() < cached.until ? cached.ticket
                : await typingTicket(auth, run.chatId, run.contextToken, controller.signal);
            if (!run.ticket || controller.signal.aborted || run.abort.signal.aborted)
                return;
            await sendTyping(auth, run.chatId, run.ticket, true, controller.signal);
            if (controller.signal.aborted)
                return;
            if (cached?.ticket !== run.ticket || Date.now() >= cached.until)
                cached = { ticket: run.ticket, until: Date.now() + 86_400_000 };
            run.typingStartedAt = Date.now();
            const renew = () => {
                if (disposed || run.ended || run.abort.signal.aborted || controller.signal.aborted)
                    return;
                if (Date.now() - (run.typingStartedAt ?? Date.now()) >= MAX_TYPING_MS) {
                    deactivateTyping(run);
                    return;
                }
                run.timer = setTimeout(() => {
                    if (run.ticket)
                        void sendTyping(auth, run.chatId, run.ticket, true, controller.signal)
                            .catch(() => { }).finally(renew);
                }, TYPING_RENEW_MS);
            };
            renew();
        }
        catch {
            cached = undefined;
            // Typing indicators are best effort and must not delay the turn.
        }
    };
    const enqueueProgress = (run, item) => {
        if (!enabledProgress || run.progressDisabled || run.ended || run.abort.signal.aborted || !run.contextToken)
            return;
        run.chain = run.chain.then(async () => {
            if (disposed || run.abort.signal.aborted || run.progressDisabled)
                return;
            try {
                await sendProgress(auth, run.chatId, run.contextToken, run.runId, item, run.abort.signal);
                run.progressFailures = 0;
            }
            catch {
                if (run.abort.signal.aborted)
                    return;
                run.progressFailures += 1;
                if (run.progressFailures >= 3)
                    run.progressDisabled = true;
            }
        });
    };
    const turnKey = (sessionId, turn) => `${sessionId}:${turn}`;
    const activate = (run) => {
        if (run.ended || run.abort.signal.aborted || run.timer || run.typing)
            return;
        latestByChat.set(run.chatId, run.runId);
        run.timer = setTimeout(() => { run.timer = undefined; void startTyping(run); }, TYPING_DELAY_MS);
    };
    const unclaim = ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
        const key = turnKey(agent.session.id, turn);
        if (message.source?.kind !== 'im' || otherTurns.has(key)) {
            otherTurns.add(key);
            if (otherTurns.size > 512)
                otherTurns.delete(otherTurns.values().next().value);
            imClaimedTurns.delete(key);
            const mixed = runs.get(key);
            if (mixed)
                finish(mixed);
            return;
        }
        imClaimedTurns.add(key);
        if (imClaimedTurns.size > 512)
            imClaimedTurns.delete(imClaimedTurns.values().next().value);
        const run = runs.get(key);
        if (run)
            activate(run);
    }, { global: true });
    const unsubscribe = ctx.on('im/activity', (raw, change) => {
        if (disposed)
            return;
        const activity = raw;
        const trigger = activity.trigger;
        if (change === 'end') {
            otherTurns.delete(turnKey(activity.session.sessionId, activity.turn));
            const claimed = imClaimedTurns.delete(turnKey(activity.session.sessionId, activity.turn));
            if (claimed && (debug || (errorNotices && activity.status === 'error')) && trigger?.chat.bot === botId && trigger.chat.ref.id === auth.ownerId) {
                const ms = Math.max(0, Date.now() - activity.startedAt);
                const text = [
                    errorNotices && activity.status === 'error' && '本轮任务执行失败，请在 DSH 的机器人会话中查看详情。',
                    debug && `本轮 Agent 处理用时 ${ms} 毫秒。`,
                ].filter(Boolean).join('\n');
                void ctx.im.send(trigger.chat.key, h.text(text), { session: activity.session.sessionId }).catch(() => { });
            }
        }
        if (!trigger || trigger.chat.bot !== botId || trigger.chat.ref.id !== auth.ownerId)
            return;
        const chatId = trigger.chat.ref.id;
        const mid = messageId(activity);
        const token = mid ? getToken(mid) : undefined;
        const key = `${activity.session.sessionId}:${activity.turn}`;
        let run = runs.get(key);
        if (change === 'start') {
            if (run)
                finish(run);
            const runId = randomUUID();
            const abort = new AbortController();
            run = {
                key, runId, chatId, contextToken: token, abort,
                startedTools: new Set(), finishedTools: new Set(), chain: Promise.resolve(),
                progressFailures: 0, progressDisabled: false, ended: false,
            };
            runs.set(key, run);
            if (imClaimedTurns.has(key))
                activate(run);
            return;
        }
        if (!run || run.abort.signal.aborted)
            return;
        if (change === 'tool' && enabledProgress && imClaimedTurns.has(key)) {
            for (const segment of activity.segments) {
                if (segment.kind !== 'tool' || /^im_(send|reply|send_file)$/.test(segment.name ?? ''))
                    continue;
                const id = segment.callId || `${segment.name || 'tool'}:${activity.segments.indexOf(segment)}`;
                const name = safeToolName(segment.name);
                if (segment.status === 'running' && !run.startedTools.has(id)) {
                    run.startedTools.add(id);
                    const item = {
                        type: 11,
                        create_time_ms: Date.now(),
                        is_completed: false,
                        tool_call_start_item: { tool_name: name, tool_call_id: segment.callId },
                    };
                    enqueueProgress(run, item);
                }
                else if (segment.status !== 'running' && run.startedTools.has(id) && !run.finishedTools.has(id)) {
                    run.finishedTools.add(id);
                    const item = {
                        type: 12,
                        create_time_ms: Date.now(),
                        is_completed: true,
                        tool_call_result_item: { tool_name: name, tool_call_id: segment.callId, status: resultStatus(segment.status) },
                    };
                    enqueueProgress(run, item);
                }
            }
        }
        if (change === 'end') {
            finish(run);
            imClaimedTurns.delete(key);
        }
    });
    return {
        getRunId(chatId) {
            if (chatId)
                return latestByChat.get(chatId);
            return latestByChat.values().next().value;
        },
        dispose() {
            if (disposed)
                return;
            disposed = true;
            commands();
            unsubscribe();
            unclaim();
            for (const run of runs.values()) {
                finish(run);
                run.abort.abort();
            }
            runs.clear();
            latestByChat.clear();
        },
    };
}
