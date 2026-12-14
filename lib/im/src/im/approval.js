import { randomBytes } from 'node:crypto';
import { h } from '@deepseek-ai/satori-element';
/** Only short, complete, read-only lookup requests are eligible for phone approval. */
export function lookupDescription(name, args) {
    if (!['web_search', 'search_web', 'weixin_web_search', 'weather', 'weixin_weather'].includes(name))
        return;
    try {
        const input = JSON.parse(args);
        if (!input || Array.isArray(input) || typeof input !== 'object')
            return;
        const fields = Object.keys(input);
        if (fields.length !== 1 || !['query', 'location', 'city'].includes(fields[0]))
            return;
        const value = input[fields[0]];
        if (typeof value !== 'string' || !value.trim() || value.length > 240 ||
            /[\p{C}]|password|token|[a-z0-9_-]{32}|密钥|密码|凭据|验证码/iu.test(value))
            return;
        return JSON.stringify(value);
    }
    catch {
        return;
    }
}
export function installApprovals(ctx) {
    const claims = new Map();
    const pending = new Map();
    const cancel = (id, turn) => {
        if (turn === undefined || claims.get(id)?.turn === turn)
            claims.delete(id);
        for (const item of pending.values()) {
            if (item.sessionId === id && (turn === undefined || item.turn === turn))
                item.settle('cancelled');
        }
    };
    ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
        const id = agent.session.id;
        const previous = claims.get(id);
        const im = message.source?.kind === 'im' && (previous?.turn !== turn || previous.im);
        if (!im || previous?.turn !== turn)
            cancel(id);
        if (ctx.im.sessions.hosted(id))
            claims.set(id, { turn, im });
    }, { global: true });
    ctx.on('im/activity', (activity, change) => {
        if (change === 'end')
            cancel(activity.session.sessionId, activity.turn);
    });
    ctx.on('agent/disposed', ({ agent }) => cancel(agent.session.id), { global: true });
    ctx.effect(() => () => {
        for (const item of pending.values())
            item.settle('cancelled');
        claims.clear();
    });
    ctx.on('im/message', async ({ message }, next) => {
        if (!message.chat.bot.startsWith('weixin:') || message.sender.self || !/^\/(approve|deny)\b/iu.test(message.text.trim()))
            return next();
        const match = /^\/(approve|deny)\s+([a-f0-9]{16})$/u.exec(message.text.trim());
        if (match && message.referrer?.approvalText === true &&
            message.chat.ref.type === 'direct' && message.sender.id === message.chat.ref.id) {
            const item = pending.get(match[2]);
            if (item && item.chat === message.chat.key)
                item.settle(match[1] === 'approve' ? 'allowed-once' : 'rejected');
        }
        return { kind: 'handled', by: 'weixin-approval' };
    }, { prepend: true });
    ctx.on('approval/request', async (req, next) => {
        const id = req.agent.session.id;
        const initial = ctx.im.activity.current(id);
        const source = initial?.trigger;
        if (!initial || !source || !req.callId || !source.chat.bot.startsWith('weixin:'))
            return next();
        const { turn } = initial;
        const current = () => {
            const record = ctx.im.sessions.hosted(id);
            const claim = claims.get(id);
            const active = ctx.im.activity.current(id);
            const bot = ctx.imConnector.list().find(b => b.satoriId === source.chat.bot && b.platform === 'weixin');
            return Boolean(claim?.im && claim.turn === turn && record?.owner === 'dispatcher' &&
                record.generation === initial.session.generation && record.bindings.length === 1 &&
                record.bindings[0]?.chat === source.chat.key && record.bindings[0].writable &&
                bot?.enabled && source.chat.source === `im-connector:${bot.id}` && bot.access.writable && bot.owner && bot.owner === source.sender.id &&
                source.chat.ref.type === 'direct' && source.chat.ref.id === bot.owner && !source.sender.self &&
                active?.turn === turn && active.status === 'running' && active.trigger?.key === source.key &&
                active.segments.some(s => s.kind === 'tool' && s.status === 'running' && s.callId === req.callId && s.name === req.toolName));
        };
        if (!current())
            return next();
        const tool = initial.segments.find(s => s.kind === 'tool' && s.callId === req.callId);
        const description = tool?.kind === 'tool' && lookupDescription(req.toolName, tool.args);
        const notice = (text, signal) => ctx.im.send(source.chat.key, h.text(text), { session: id, signal });
        if (!description || pending.size >= 8) {
            void notice('本次操作需要你在 DSH 桌面端查看详情并审批。', req.signal).catch(() => { });
            return next();
        }
        const code = randomBytes(8).toString('hex');
        const signal = AbortSignal.any([AbortSignal.timeout(120000), ...(req.signal ? [req.signal] : [])]);
        if (signal.aborted)
            return 'cancelled';
        let resolve;
        const result = new Promise(done => { resolve = done; });
        const settle = (decision) => {
            if (!pending.delete(code))
                return;
            if (decision === 'cancelled' || signal.aborted)
                return resolve('cancelled');
            try {
                resolve(current() ? decision : 'cancelled');
            }
            catch {
                resolve('cancelled');
            }
        };
        const abort = () => settle('cancelled');
        pending.set(code, { chat: source.chat.key, sessionId: id, turn, settle });
        signal.addEventListener('abort', abort, { once: true });
        try {
            const prompt = `DSH 请求使用 ${req.toolName} 查询 ${description}。\n两分钟内回复 /approve ${code} 允许一次，或 /deny ${code} 拒绝。`;
            void notice(prompt, signal).then(receipt => {
                if (receipt.status !== 'confirmed')
                    settle('unavailable');
            }).catch(() => settle('unavailable'));
            return await result;
        }
        finally {
            signal.removeEventListener('abort', abort);
            pending.delete(code);
        }
    }, { prepend: true, global: true });
}
