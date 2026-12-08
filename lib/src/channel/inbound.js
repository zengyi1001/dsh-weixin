import { randomUUID } from 'node:crypto';
import { ChannelError } from './delivery.js';
import { normalizePrompt } from './inbox.js';
import { RoutingModelError } from './model-router.js';
import { namesExplicitCapability } from './router.js';
import { WeixinSuperAgent } from './superagent.js';
const MAX_ACTIVE = 16;
const ROUTING_TIMEOUT_MS = 25_000;
export class ChannelInbound {
    ctx;
    runtime;
    modelRouter;
    defaultCapability;
    decisions = new Map();
    active = new Set();
    tails = new Map();
    constructor(ctx, runtime, modelRouter, defaultCapability) {
        this.ctx = ctx;
        this.runtime = runtime;
        this.modelRouter = modelRouter;
        this.defaultCapability = defaultCapability;
    }
    async settle() {
        await Promise.allSettled(this.decisions.values());
        await Promise.allSettled(this.active);
    }
    receive(binding, text, token, messageId, options = {}) {
        const scope = JSON.stringify([binding.epoch, binding.auth.ownerId]);
        const previous = this.decisions.get(scope);
        const current = Promise.resolve(previous).catch(() => { }).then(() => this.route(binding, text, token, messageId, options))
            .finally(() => { if (this.decisions.get(scope) === current)
            this.decisions.delete(scope); });
        this.decisions.set(scope, current);
        return current;
    }
    async route(binding, text, token, messageId, options) {
        const peerId = binding.auth.ownerId;
        const id = messageId ?? randomUUID();
        const store = this.runtime.store;
        const inboundKey = { bindingEpoch: binding.epoch, peerId, messageId: id };
        if (binding.signal.aborted || (messageId && store.hasInbound(inboundKey)))
            return true;
        if (messageId && store.hasSelectedClawbot(inboundKey))
            return false;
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
        const versions = new Map(targets.map(target => {
            const route = this.runtime.targets.get(target.targetId);
            return [target.targetId, route ? this.runtime.targetAccessVersion(route) : saved.get(target.targetId)?.accessVersion];
        }));
        const recent = store.listRoutes(binding.epoch, peerId, 12).flatMap(entry => {
            const sameClawbot = entry.decision === 'default' && entry.interactionId
                && entry.interactionId === options.clawbotConversationId;
            if (!sameClawbot && (!entry.targetId || !autoTargets.has(entry.targetId)
                || !entry.accessVersion || entry.accessVersion !== versions.get(entry.targetId)))
                return [];
            if (entry.outcome !== 'queued')
                return [];
            return [{ text: entry.userText.slice(0, 480), ...(entry.replyText ? { reply: entry.replyText.slice(0, 480) } : {}),
                    ...(entry.hasFile ? { hasFile: true } : {}),
                    ...(sameClawbot ? {} : { targetId: entry.targetId, interactionId: entry.interactionId }) }];
        });
        const pending = store.readRoutingClarification(binding.epoch, peerId);
        const allowedWaits = waits.slice(0, 20);
        const candidates = targets.filter(entry => entry.auto || allowedWaits.some(wait => wait.targetId === entry.targetId)
            || entry.explicit && namesExplicitCapability(text, entry))
            .slice(0, 24)
            .map(entry => ({ ...entry, canOpen: entry.canOpen !== false && (entry.auto || namesExplicitCapability(text, entry)) }));
        const candidateIds = new Set(candidates.map(candidate => candidate.targetId));
        const optionsById = new Map((pending?.choices ?? []).flatMap((choice, index) => {
            const target = targets.find(item => item.targetId === choice.targetId);
            if (!target || !choice.accessVersion || choice.accessVersion !== versions.get(choice.targetId)
                || (choice.requireAuto ? !target.auto : !target.auto && !target.explicit))
                return [];
            const decision = choice.decision;
            if (decision.kind === 'invoke' && target.canOpen === false)
                return [];
            if (decision.kind === 'continue' && (decision.waitId
                ? !waits.some(wait => wait.waitId === decision.waitId)
                : !conversations.some(conversation => conversation.interactionId === decision.interactionId)))
                return [];
            return [[String(index + 1), choice]];
        }));
        const choiceOptions = [...optionsById].map(([id, choice]) => ({
            id, label: choice.label, targetId: choice.targetId,
            ...(choice.decision.kind === 'continue' ? {
                interactionId: choice.decision.interactionId, waitId: choice.decision.waitId,
            } : {}),
        }));
        const input = {
            text: text.slice(0, 4000),
            ...(options.media ? { media: true } : {}),
            recent: recent.filter(item => !item.targetId || candidateIds.has(item.targetId)),
            targets: candidates.map(({ targetId, title, description, examples, projectLabel, explicit, auto, alias, canOpen }) => ({ targetId, title, description, examples, projectLabel, explicit, auto, alias, canOpen })),
            waits: allowedWaits.filter(wait => candidateIds.has(wait.targetId)).map(wait => ({
                waitId: wait.waitId, interactionId: wait.interactionId, targetId: wait.targetId,
                label: wait.prompt.taskLabel, question: wait.prompt.text, expectedAnswers: wait.prompt.expectedAnswers,
            })),
            conversations: conversations.filter(item => candidateIds.has(item.targetId)).map(item => ({
                interactionId: item.interactionId, targetId: item.targetId, title: item.title ?? '会话',
            })),
            ...(pending && optionsById.size ? { clarification: {
                    text: pending.text,
                    question: clarificationQuestion(choiceOptions),
                    options: choiceOptions,
                } } : {}),
            ...(this.defaultCapability ? { defaultCapability: this.defaultCapability } : {}),
        };
        const noticeRequestId = randomUUID();
        const notify = (message, requestId = noticeRequestId) => this.runtime.notify(binding, token, `notice:${id}`, message, requestId);
        const router = new WeixinSuperAgent(this.modelRouter ?? this.ctx.get('weixinChannelRouter'));
        const started = performance.now();
        const timeout = AbortSignal.timeout(ROUTING_TIMEOUT_MS);
        const signal = AbortSignal.any([binding.signal, timeout]);
        let selection;
        let failure = 'invalid-decision';
        let finishKind;
        let attempts;
        try {
            selection = await withAbort(router.decide(input, signal), signal);
        }
        catch (error) {
            failure = timeout.aborted ? 'timeout' : error instanceof RoutingModelError ? error.reason : 'model-error';
            if (error instanceof RoutingModelError)
                ({ finishKind, attempts } = error);
        }
        if (binding.signal.aborted)
            return true;
        if (!selection)
            console.warn('[dsh-weixin] intelligent routing failed', JSON.stringify({
                reason: failure, finishKind, attempts, elapsedMs: Math.round(performance.now() - started),
                targets: input.targets.length, conversations: input.conversations?.length ?? 0, waits: input.waits.length,
            }));
        const selected = selection?.kind === 'confirm' && store.readRoutingClarification(binding.epoch, peerId)
            ? optionsById.get(selection.optionId) : undefined;
        const original = selected && pending ? pending.text : text;
        const trace = { userText: options.media ? '' : original, decision: selection?.kind ?? 'failed',
            strategy: 'model', outcome: 'handled' };
        function finish(outcome, onClaim) {
            return store.claimInbound({ ...inboundKey, requestId: noticeRequestId }, () => {
                store.putRoute({ ...inboundKey, ...trace, requestId: noticeRequestId, outcome });
                onClaim?.();
            });
        }
        if (!selection) {
            if (finish('unavailable')) {
                notify('智能分派暂不可用，请稍后重试。');
            }
            return true;
        }
        if (selection.kind === 'confirm' && !selected) {
            if (finish('rejected'))
                notify('这次澄清已失效，请重新发起。');
            return true;
        }
        const decision = selected?.decision ?? selection;
        if (decision.kind === 'repeatClarification') {
            const active = store.readRoutingClarification(binding.epoch, peerId) ? input.clarification : undefined;
            if (active && finish('handled'))
                notify(active.question);
            else if (!active && finish('rejected'))
                notify('这次澄清已失效，请重新发起。');
            return true;
        }
        if (decision.kind === 'default') {
            store.putRoute({ ...inboundKey, ...trace, outcome: 'selected' });
            return false;
        }
        if (decision.kind === 'catalog') {
            if (finish('handled', () => store.clearRoutingClarification(binding.epoch, peerId))) {
                const labels = this.runtime.authorizedCapabilities(binding).slice(0, 20)
                    .map(item => `• ${item.plugin} · ${item.capability}：${item.description}`);
                notify(labels.length ? `可用能力\n${labels.join('\n')}` : '目前没有已授权的插件能力。');
            }
            return true;
        }
        if (decision.kind === 'clarify') {
            const choices = decision.candidateIds.flatMap((candidateId) => {
                const target = targets.find(item => item.targetId === candidateId);
                if (target)
                    return [{ label: target.title, requireAuto: target.auto, targetId: target.targetId, accessVersion: versions.get(target.targetId), decision: { kind: 'invoke', targetId: target.targetId } }];
                const wait = waits.find(item => item.waitId === candidateId);
                if (wait)
                    return [{ label: wait.prompt.taskLabel, targetId: wait.targetId, accessVersion: versions.get(wait.targetId), requireAuto: wait.prompt.routing?.permission === 'inbound.auto', decision: { kind: 'continue', waitId: wait.waitId, interactionId: wait.interactionId } }];
                const conversation = conversations.find(item => item.interactionId === candidateId);
                if (conversation)
                    return [{ label: conversation.title ?? '会话', targetId: conversation.targetId, accessVersion: versions.get(conversation.targetId), requireAuto: true,
                            decision: { kind: 'continue', interactionId: conversation.interactionId } }];
                return [];
            }).slice(0, 8);
            if (choices.length < 2) {
                if (finish('rejected')) {
                    notify('候选会话已变更，请重新描述你要处理的事项。');
                }
                return true;
            }
            const question = clarificationQuestion(choices.map(({ label }, index) => ({ id: String(index + 1), label })));
            if (finish('handled', () => store.writeRoutingClarification(binding.epoch, peerId, { text: text.slice(0, 4000), choices }, Date.now() + 120_000))) {
                notify(question);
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
            if (finish('rejected')) {
                notify('这项任务或能力已经不可用，请重新发起。');
            }
            return true;
        }
        const requireAuto = selected?.requireAuto ?? (wait ? wait.prompt.routing?.permission === 'inbound.auto' : target.auto);
        const permission = wait?.prompt.routing?.permission ?? (requireAuto ? 'inbound.auto' : 'inbound.explicit');
        const allowed = (checked) => route ? this.runtime.targetAllowed(route, binding, checked)
            : Boolean(persisted && this.runtime.savedTargetAllowed(persisted, binding, checked));
        const version = route ? this.runtime.targetAccessVersion(route) : persisted?.accessVersion;
        if (!version || version !== versions.get(target.targetId) || (selected && selected.accessVersion !== version) || !allowed(permission) || (requireAuto && !allowed('inbound.auto'))) {
            if (finish('rejected')) {
                notify('这项能力的微信通道权限已经变更。');
            }
            return true;
        }
        if (route?.handler && this.active.size >= MAX_ACTIVE) {
            if (finish('rejected')) {
                notify('微信待处理任务较多，请稍后再试。');
            }
            return true;
        }
        const requestId = randomUUID();
        const interactionId = wait?.interactionId ?? conversation?.interactionId ?? randomUUID();
        const request = {
            requestId, interactionId, targetId: target.targetId, kind: wait || conversation ? 'followup' : 'invocation',
            text: original, attachments: [], stateRef: wait?.prompt.stateRef ?? conversation?.stateRef, waitId: wait?.waitId,
        };
        if (!route?.handler) {
            const accepted = this.runtime.inbox.enqueue(binding, token, { ...inboundKey, requestId, waitId: wait?.waitId }, permission, request, version, target.title, requireAuto, { ...trace, outcome: 'queued' });
            if (!accepted && finish('rejected')) {
                notify('该会话已变更或收件箱暂不可用，请重新发送。');
            }
            return true;
        }
        if (!store.claimInbound({ ...inboundKey, requestId, waitId: wait?.waitId }, () => {
            store.putRoute({ ...inboundKey, ...trace, requestId, targetId: target.targetId, interactionId, accessVersion: version, outcome: 'queued' });
            if (selected || decision.kind === 'invoke')
                store.clearRoutingClarification(binding.epoch, peerId);
            if (!wait)
                store.createInteraction({ interactionId, bindingEpoch: binding.epoch, peerId, targetId: target.targetId,
                    destinationRef: 'owner', title: target.title });
        }))
            return true;
        const previous = this.tails.get(target.targetId) ?? Promise.resolve();
        const task = previous.then(() => this.dispatch(route, binding, token, permission, requireAuto, request)).catch(() => {
            this.ctx.logger.warn('dsh-weixin: authorized target failed to handle an inbound request');
            if (!binding.signal.aborted)
                notify(`${target.title}暂时无法处理这条消息，请稍后重试。`, requestId);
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
                    const receipt = this.runtime.reply(route, binding, permission, token, `${request.requestId}:${replyIndex++}`, content, undefined, request.requestId);
                    const accepted = await this.runtime.delivery.completed(receipt.deliveryId) ?? receipt;
                    if (accepted.status === 'accepted')
                        this.runtime.store.noteRouteReply(binding.epoch, binding.auth.ownerId, request.requestId, content.text, Boolean(content.file), accepted.deliveryId);
                    return accepted;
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
                        const receipt = this.runtime.reply(route, binding, permission, token, `${request.requestId}:${replyIndex++}`, { text: `${wait.taskLabel} · ${wait.text}` }, undefined, request.requestId);
                        const delivery = await this.runtime.delivery.completed(receipt.deliveryId);
                        if (delivery?.status === 'accepted')
                            store.noteRouteReply(binding.epoch, binding.auth.ownerId, request.requestId, wait.text, false, delivery.deliveryId);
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
function clarificationQuestion(choices) {
    return `你说的是哪一项？\n${choices.map(({ id, label }) => `${id}. ${label}`).join('\n')}\n你可以直接说明你指哪一项。`;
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
