import { randomUUID } from 'node:crypto';
import { ChannelError } from './delivery.js';
import { normalizePrompt } from './inbox.js';
import { exactRoute, validateRoute } from './router.js';
const MAX_ACTIVE = 16;
export class ChannelInbound {
    ctx;
    runtime;
    modelRouter;
    defaultCapability;
    clarification;
    active = new Set();
    tails = new Map();
    constructor(ctx, runtime, modelRouter, defaultCapability) {
        this.ctx = ctx;
        this.runtime = runtime;
        this.modelRouter = modelRouter;
        this.defaultCapability = defaultCapability;
    }
    async settle() {
        await Promise.allSettled(this.active);
    }
    async receive(binding, text, token, messageId) {
        const peerId = binding.auth.ownerId;
        const id = messageId ?? randomUUID();
        const store = this.runtime.store;
        const inboundKey = { bindingEpoch: binding.epoch, peerId, messageId: id };
        if (messageId && store.hasInbound(inboundKey))
            return true;
        const targets = [...this.runtime.targets.values()].flatMap(route => {
            const explicit = this.runtime.targetAllowed(route, binding, 'inbound.explicit');
            const auto = this.runtime.targetAllowed(route, binding, 'inbound.auto');
            return explicit || auto ? [{ ...route.target, alias: route.alias, explicit, auto }] : [];
        });
        const activeInteractions = store.listActiveInteractions(binding.epoch, peerId);
        const openWaits = store.listOpenWaits(binding.epoch, peerId);
        const saved = new Map();
        for (const { targetId } of [...activeInteractions, ...openWaits]) {
            if (saved.has(targetId) || this.runtime.targets.has(targetId))
                continue;
            const persisted = store.getInboxCapability(targetId);
            if (!persisted)
                continue;
            const explicit = this.runtime.savedTargetAllowed(persisted, binding, 'inbound.explicit');
            const auto = this.runtime.savedTargetAllowed(persisted, binding, 'inbound.auto');
            if (!explicit && !auto)
                continue;
            saved.set(targetId, persisted);
            targets.push({ ...persisted.target, canOpen: false, explicit, auto });
        }
        if (!targets.length && text !== '/apps' && !this.clarification)
            return false;
        const waits = openWaits.filter(wait => {
            const route = this.runtime.targets.get(wait.targetId);
            const scope = wait.prompt.routing;
            if (!scope)
                return false;
            if (route)
                return scope.accessVersion === this.runtime.targetAccessVersion(route)
                    && this.runtime.targetAllowed(route, binding, scope.permission) && this.runtime.targetAllowed(route, binding, 'interaction.reply');
            const persisted = saved.get(wait.targetId);
            return persisted && scope.accessVersion === persisted.accessVersion
                && this.runtime.savedTargetAllowed(persisted, binding, scope.permission)
                && this.runtime.savedTargetAllowed(persisted, binding, 'interaction.reply');
        });
        const autoTargets = new Set(targets.filter(target => target.auto).map(target => target.targetId));
        const conversations = activeInteractions
            .filter(item => autoTargets.has(item.targetId) && !this.runtime.targets.get(item.targetId)?.handler)
            .slice(0, 24);
        const input = {
            text: text.slice(0, 4000),
            targets: targets.map(({ targetId, title, description, examples, projectLabel, explicit, auto, alias, canOpen }) => ({ targetId, title, description, examples, projectLabel, explicit, auto, alias, canOpen })),
            waits: waits.map(wait => ({ waitId: wait.waitId, interactionId: wait.interactionId, targetId: wait.targetId,
                label: wait.prompt.taskLabel, question: wait.prompt.text, expectedAnswers: wait.prompt.expectedAnswers })),
            conversations: conversations.map(item => ({ interactionId: item.interactionId, targetId: item.targetId,
                title: item.title ?? '会话' })),
            ...(this.defaultCapability ? { defaultCapability: this.defaultCapability } : {}),
        };
        const notify = (message) => this.runtime.notify(binding, token, `notice:${id}`, message);
        if (text === '/apps' || (targets.length > 0 && /^你能帮我做什么[？?]?$/u.test(text))) {
            if (store.claimInbound({ ...inboundKey, requestId: randomUUID() })) {
                const labels = targets.filter(target => target.canOpen !== false).slice(0, 20)
                    .map(target => `• ${target.title}${target.examples[0] ? ` · ${target.examples[0]}` : ''}`);
                notify(labels.length ? `可用能力\n${labels.join('\n')}` : '目前没有已授权的插件能力。');
            }
            return true;
        }
        let original = text;
        let decision;
        let requireAuto = false;
        const clarification = this.clarification;
        if (clarification?.epoch === binding.epoch && clarification.expiresAt > Date.now()) {
            const choice = selectChoice(clarification.choices, text);
            if (choice) {
                decision = choice.decision;
                requireAuto = choice.requireAuto === true;
                original = clarification.text;
                this.clarification = undefined;
            }
        }
        else if (clarification) {
            this.clarification = undefined;
        }
        if (!decision) {
            const exact = exactRoute(input);
            decision = exact?.decision;
            requireAuto = exact?.requireAuto ?? false;
        }
        if (!decision && (targets.some(entry => entry.auto) || waits.length)) {
            const router = this.ctx.get('weixinChannelRouter') ?? this.modelRouter;
            if (router) {
                try {
                    const automaticTargets = input.targets.filter(target => target.auto).slice(0, 24);
                    const candidateIds = new Set(automaticTargets.map(target => target.targetId));
                    const candidates = { ...input, targets: automaticTargets,
                        waits: input.waits.filter(wait => candidateIds.has(wait.targetId)).slice(0, 20),
                        conversations: input.conversations?.filter(item => candidateIds.has(item.targetId)) };
                    const response = await decideWithTimeout(router.decide.bind(router), structuredClone(candidates), binding.signal);
                    decision = validateRoute(response, candidates);
                    requireAuto = true;
                }
                catch { /* The deterministic paths remain available if the adapter cannot decide. */ }
                if (!decision) {
                    if (binding.signal.aborted)
                        return true;
                    if (store.claimInbound({ ...inboundKey, requestId: randomUUID() }))
                        notify('智能分派暂不可用，请直接说出能力或任务名称后重试。');
                    return true;
                }
            }
        }
        if (!decision || decision.kind === 'default')
            return false;
        if (decision.kind === 'clarify') {
            const choices = decision.candidateIds.flatMap((candidateId) => {
                const target = targets.find(item => item.targetId === candidateId);
                if (target)
                    return [{ label: target.title, requireAuto, decision: { kind: 'invoke', targetId: target.targetId } }];
                const wait = waits.find(item => item.waitId === candidateId);
                if (wait)
                    return [{ label: wait.prompt.taskLabel, decision: { kind: 'continue', waitId: wait.waitId, interactionId: wait.interactionId } }];
                const conversation = conversations.find(item => item.interactionId === candidateId);
                if (conversation)
                    return [{ label: conversation.title ?? '会话', requireAuto: true,
                            decision: { kind: 'continue', interactionId: conversation.interactionId } }];
                return [];
            }).slice(0, 8);
            if (choices.length < 2)
                return false;
            if (store.claimInbound({ ...inboundKey, requestId: randomUUID() })) {
                this.clarification = { epoch: binding.epoch, text, choices, expiresAt: Date.now() + 120_000 };
                notify(`你说的是哪一项？\n${choices.map(({ label }, index) => `${index + 1}. ${label}`).join('\n')}\n回复任务名或序号即可。`);
            }
            return true;
        }
        const wait = decision.kind === 'continue' ? waits.find(item => item.waitId === decision.waitId) : undefined;
        const conversation = decision.kind === 'continue' && !wait
            ? conversations.find(item => item.interactionId === decision.interactionId) : undefined;
        const targetId = decision.kind === 'invoke' ? decision.targetId : wait?.targetId ?? conversation?.targetId;
        const target = targets.find(item => item.targetId === targetId);
        const route = target && this.runtime.targets.get(target.targetId);
        const persisted = target && decision.kind === 'continue' ? saved.get(target.targetId) : undefined;
        if (!target || (!route && !persisted)) {
            if (store.claimInbound({ ...inboundKey, requestId: randomUUID() }))
                notify('这项任务或能力已经不可用，请重新发起。');
            return true;
        }
        const permission = wait?.prompt.routing?.permission ?? (requireAuto || !target.explicit ? 'inbound.auto' : 'inbound.explicit');
        const allowed = (checked) => route ? this.runtime.targetAllowed(route, binding, checked)
            : Boolean(persisted && this.runtime.savedTargetAllowed(persisted, binding, checked));
        if (!allowed(permission) || (requireAuto && !allowed('inbound.auto'))) {
            if (store.claimInbound({ ...inboundKey, requestId: randomUUID() }))
                notify('这项能力的微信通道权限已经变更。');
            return true;
        }
        if (route?.handler && this.active.size >= MAX_ACTIVE) {
            if (store.claimInbound({ ...inboundKey, requestId: randomUUID() }))
                notify('微信待处理任务较多，请稍后再试。');
            return true;
        }
        const requestId = randomUUID();
        const interactionId = wait?.interactionId ?? conversation?.interactionId ?? randomUUID();
        const request = {
            requestId, interactionId, targetId: target.targetId, kind: wait || conversation ? 'followup' : 'invocation',
            text: original, attachments: [], stateRef: wait?.prompt.stateRef ?? conversation?.stateRef,
        };
        if (!route?.handler) {
            const version = route ? this.runtime.targetAccessVersion(route) : persisted?.accessVersion;
            const accepted = version && this.runtime.inbox.enqueue(binding, token, { ...inboundKey, requestId, waitId: wait?.waitId }, permission, request, version, target.title, requireAuto);
            if (!accepted)
                notify('该会话已变更或收件箱暂不可用，请重新发送。');
            return true;
        }
        if (!store.claimInbound({ ...inboundKey, requestId, waitId: wait?.waitId }))
            return true;
        if (!wait)
            store.createInteraction({ interactionId, bindingEpoch: binding.epoch, peerId, targetId: target.targetId,
                destinationRef: 'owner', title: target.title });
        const previous = this.tails.get(target.targetId) ?? Promise.resolve();
        const task = previous.then(() => this.dispatch(route, binding, token, permission, requireAuto, request)).catch(() => {
            this.ctx.logger.warn('dsh-weixin: authorized target failed to handle an inbound request');
            if (!binding.signal.aborted)
                notify(`${target.title}暂时无法处理这条消息，请稍后重试。`);
        }).catch(() => { }).finally(() => {
            this.active.delete(task);
            if (this.tails.get(target.targetId) === task)
                this.tails.delete(target.targetId);
        });
        this.active.add(task);
        this.tails.set(target.targetId, task);
        return true;
    }
    async dispatch(route, binding, token, permission, requireAuto, request) {
        if (!route.handler)
            return;
        const local = new AbortController();
        const signal = AbortSignal.any([local.signal, binding.signal, route.registration.signal, AbortSignal.timeout(30_000)]);
        let replyIndex = 0;
        let waiting = false;
        function checkOpen() {
            signal.throwIfAborted();
            if (replyIndex >= 8)
                throw new ChannelError('reply_limit', '该任务本轮的回复已达到上限。');
        }
        try {
            if (!this.runtime.targetAllowed(route, binding, permission)
                || (requireAuto && !this.runtime.targetAllowed(route, binding, 'inbound.auto')))
                return;
            await withAbort(Promise.resolve(route.handler(request, {
                signal,
                reply: async (content) => {
                    checkOpen();
                    return this.runtime.reply(route, binding, permission, token, `${request.requestId}:${replyIndex++}`, content);
                },
                requestReply: async (prompt) => {
                    checkOpen();
                    if (waiting)
                        throw new ChannelError('already_waiting', '该任务本轮已有一个待回答的问题。');
                    const wait = normalizePrompt(prompt);
                    const store = this.runtime.store;
                    const waitId = randomUUID();
                    const record = store.createReplyWait({ waitId, interactionId: request.interactionId,
                        bindingEpoch: binding.epoch, peerId: binding.auth.ownerId, targetId: request.targetId,
                        prompt: { ...wait, routing: { accessVersion: this.runtime.targetAccessVersion(route), permission } }, expiresAt: wait.expiresAt });
                    waiting = true;
                    try {
                        const receipt = this.runtime.reply(route, binding, permission, token, `${request.requestId}:${replyIndex++}`, { text: `${wait.taskLabel} · ${wait.text}` });
                        const delivery = await this.runtime.delivery.completed(receipt.deliveryId);
                        if (delivery?.status === 'blocked') {
                            store.finishReplyWait(waitId, 'cancelled');
                            return { waitId, status: 'cancelled' };
                        }
                        return record;
                    }
                    catch (error) {
                        store.finishReplyWait(waitId, 'cancelled');
                        throw error;
                    }
                },
            })), signal);
        }
        finally {
            local.abort();
        }
    }
}
function selectChoice(choices, text) {
    const value = text.normalize('NFKC').trim().replace(/[。！!]+$/u, '');
    if (/^[1-8]$/u.test(value))
        return choices[Number(value) - 1];
    const label = value.replace(/(?:那份|那项|这个)$/u, '');
    const matches = choices.filter(choice => choice.label === label || (label.length > 1 && choice.label.includes(label)));
    return matches.length === 1 ? matches[0] : undefined;
}
async function withAbort(task, signal) {
    let abort = () => { };
    try {
        const cancelled = new Promise((_, reject) => {
            abort = () => reject(signal.reason);
            if (signal.aborted)
                abort();
            else
                signal.addEventListener('abort', abort, { once: true });
        });
        return await Promise.race([task, cancelled]);
    }
    finally {
        signal.removeEventListener('abort', abort);
    }
}
function decideWithTimeout(decide, input, signal) {
    const active = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
    return withAbort(decide(input, active), active);
}
