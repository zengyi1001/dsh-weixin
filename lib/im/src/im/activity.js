import { sendTyping, typingTicket } from '../ilink.js';
const TYPING_DELAY_MS = 600;
const TYPING_RENEW_MS = 5_000;
const MAX_TYPING_MS = 120_000;
function messageId(activity) {
    const referrer = activity.trigger?.referrer;
    if (!referrer || typeof referrer !== 'object')
        return undefined;
    const id = referrer.messageId;
    return typeof id === 'string' && id ? id : undefined;
}
function legacyWritable({ session, trigger }) {
    const bindings = session.bindings;
    return bindings?.some(binding => binding.chat === trigger?.chat.key && binding.writable) ?? false;
}
/** Attach Weixin typing indicators to native DSH activity. */
export function installActivity(ctx, botId, auth, getToken) {
    const im = ctx.get('im');
    const canType = async (activity) => {
        const { session, trigger } = activity;
        if (!im?.resolveChat)
            return legacyWritable(activity);
        try {
            const target = await im.resolveChat({ session, trigger, kind: 'output', purpose: 'output' });
            return target.key === trigger?.chat.key;
        }
        catch {
            return false;
        }
    };
    const runs = new Map();
    let disposed = false;
    let cached;
    const finish = (run) => {
        if (run.abort.signal.aborted)
            return;
        if (runs.get(run.key) === run)
            runs.delete(run.key);
        clearTimeout(run.timer);
        run.abort.abort();
        if (run.ticket)
            void sendTyping(auth, run.chatId, run.ticket, false, AbortSignal.timeout(8000)).catch(() => { });
    };
    const startTyping = async (run) => {
        const { signal } = run.abort;
        if (signal.aborted)
            return;
        try {
            if (!(await canType(run.activity)) || signal.aborted)
                return finish(run);
            run.ticket =
                cached && Date.now() < cached.until
                    ? cached.ticket
                    : await typingTicket(auth, run.chatId, run.contextToken, signal);
            if (!run.ticket || signal.aborted)
                return finish(run);
            await sendTyping(auth, run.chatId, run.ticket, true, signal);
            if (signal.aborted)
                return;
            if (cached?.ticket !== run.ticket || Date.now() >= cached.until)
                cached = { ticket: run.ticket, until: Date.now() + 86_400_000 };
            const startedAt = Date.now();
            const renew = () => {
                if (signal.aborted)
                    return;
                if (Date.now() - startedAt >= MAX_TYPING_MS) {
                    finish(run);
                    return;
                }
                run.timer = setTimeout(async () => {
                    if (!(await canType(run.activity)) || signal.aborted)
                        return finish(run);
                    if (run.ticket)
                        void sendTyping(auth, run.chatId, run.ticket, true, signal)
                            .catch(() => { })
                            .finally(renew);
                }, TYPING_RENEW_MS);
            };
            renew();
        }
        catch {
            if (signal.aborted)
                return;
            cached = undefined;
            finish(run);
            // Typing indicators are best effort and must not delay the turn.
        }
    };
    const unsubscribe = ctx.on('im/activity', (activity, change) => {
        if (disposed)
            return;
        const key = `${activity.session.sessionId}:${activity.turn}`;
        const run = runs.get(key);
        if (change === 'end') {
            if (run)
                finish(run);
            return;
        }
        const trigger = activity.trigger;
        const chat = trigger?.chat;
        if (!trigger ||
            !chat ||
            trigger.via !== 'platform' ||
            trigger.sender.self ||
            trigger.sender.id !== auth.ownerId ||
            chat.bot !== botId ||
            chat.ref.type !== 'direct' ||
            chat.ref.id !== auth.ownerId ||
            (!im?.resolveChat && !legacyWritable(activity))) {
            if (run)
                finish(run);
            return;
        }
        if (change === 'start') {
            if (run)
                finish(run);
            const mid = messageId(activity);
            const contextToken = mid && getToken(mid);
            if (!contextToken)
                return;
            const next = {
                key,
                activity,
                chatId: chat.ref.id,
                contextToken,
                abort: new AbortController(),
            };
            runs.set(key, next);
            next.timer = setTimeout(() => {
                next.timer = undefined;
                void startTyping(next);
            }, TYPING_DELAY_MS);
            return;
        }
    });
    return {
        dispose() {
            if (disposed)
                return;
            disposed = true;
            unsubscribe();
            for (const run of runs.values())
                finish(run);
            runs.clear();
        },
    };
}
