import { randomUUID } from 'node:crypto';
import { ChannelError } from './delivery.js';
import { normalizePrompt } from './inbox.js';
import { WeixinSuperAgent } from './superagent.js';
import { accountInboxConversationId } from './service.js';
const MAX_ACTIVE = 16;
export class ChannelInbound {
    ctx;
    runtime;
    modelRouter;
    decisions = new Map();
    active = new Set();
    tails = new Map();
    constructor(ctx, runtime, modelRouter) {
        this.ctx = ctx;
        this.runtime = runtime;
        this.modelRouter = modelRouter;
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
    receiveInbox(binding, text, token, messageId, attachments) {
        const selection = this.runtime.inboxSelection?.(binding.epoch);
        const targetId = selection?.inboxTargetId;
        const route = targetId ? this.runtime.targets.get(targetId) : undefined;
        const permission = 'inbound.auto';
        const { store } = this.runtime;
        const requestId = randomUUID();
        const key = { bindingEpoch: binding.epoch, peerId: binding.auth.ownerId, messageId, requestId };
        const trace = { userText: attachments.length ? '' : text, decision: 'inbox', strategy: 'inbox' };
        if (binding.signal.aborted || store.hasInbound(key))
            return false;
        const reject = (message) => {
            if (store.claimInbound(key, () => store.putRoute({ ...key, ...trace, targetId, outcome: 'rejected' }))) {
                this.runtime.notify(binding, token, `inbox:${messageId}`, message, requestId);
            }
            return false;
        };
        if (!targetId || !route || route.handler || !selection?.inboxGrantId
            || !this.runtime.targetAllowed(route, binding, permission)
            || !this.runtime.targetAllowed(route, binding, 'interaction.reply')) {
            return reject('目标收件箱暂不可用。请在微信 ClawBot 的会话设置中检查接收插件。');
        }
        const accessVersion = this.runtime.inboxAccessVersion(route, binding);
        const conversationId = accountInboxConversationId(binding, targetId, selection.inboxGrantId);
        const names = attachments.slice(0, 12).map(name => name.slice(0, 120)).join('、');
        const request = {
            requestId, interactionId: conversationId, targetId,
            kind: store.getInteraction(conversationId) ? 'followup' : 'invocation',
            text: names ? `${text}${text ? '\n\n' : ''}［微信附件：${names}］` : text,
            attachments: [],
        };
        return this.runtime.inbox.enqueue(binding, token, key, permission, request, accessVersion, route.target.title, true, { ...trace, outcome: 'queued' }) || reject('收件箱暂时无法接收消息，请稍后重发。');
    }
    async route(binding, text, token, messageId, options) {
        const id = messageId ?? randomUUID();
        const store = this.runtime.store;
        const inboundKey = { bindingEpoch: binding.epoch, peerId: binding.auth.ownerId, messageId: id };
        if (binding.signal.aborted || (messageId && store.hasInbound(inboundKey)))
            return true;
        const exclusive = store.exclusiveAccess(binding.epoch);
        if (!exclusive)
            return false;
        return this.routeExclusive(binding, text, token, id, options, exclusive);
    }
    async routeExclusive(binding, text, token, messageId, options, ownership) {
        const { store } = this.runtime;
        const peerId = binding.auth.ownerId;
        const requestId = randomUUID();
        const key = { bindingEpoch: binding.epoch, peerId, messageId, requestId };
        const targetId = ownership.request.targetId;
        const trace = { userText: options.media ? '' : text, decision: 'exclusive', strategy: 'exclusive' };
        const reject = (message) => {
            if (store.claimInbound(key, () => store.putRoute({ ...key, ...trace, targetId, outcome: 'rejected' }))) {
                this.runtime.notify(binding, token, `exclusive:${messageId}`, message, requestId);
            }
            return true;
        };
        const receiver = this.runtime.exclusiveRoute(binding, ownership);
        if (!receiver || !targetId)
            return reject('当前独占接收插件不可用，请在 DSH Web 的通道授权中检查。');
        const { route, permission } = receiver;
        const { conversationId } = ownership;
        const accessVersion = this.runtime.targetAccessVersion(route);
        const model = this.modelRouter ?? this.ctx.get('weixinChannelRouter');
        const openWaits = () => store.listOpenWaits(binding.epoch, peerId).filter(wait => wait.targetId === targetId
            && wait.interactionId === conversationId && wait.prompt.routing?.accessVersion === accessVersion
            && wait.prompt.routing.permission === permission);
        let wait;
        if (text && !options.media && model) {
            const candidates = openWaits();
            if (candidates.length) {
                const signal = AbortSignal.any([binding.signal, AbortSignal.timeout(8_000)]);
                try {
                    const decision = await withAbort(new WeixinSuperAgent(model).decide({ text: text.slice(0, 4000), targets: [], recent: [],
                        waits: candidates.map(item => ({ waitId: item.waitId, interactionId: conversationId, targetId,
                            label: item.prompt.taskLabel, question: item.prompt.text, expectedAnswers: item.prompt.expectedAnswers })),
                    }, signal), signal);
                    if (decision?.kind === 'continue')
                        wait = openWaits().find(item => item.waitId === decision.waitId);
                }
                catch { /* A wait match never determines the receiving plugin. */ }
            }
        }
        if (binding.signal.aborted)
            return true;
        const latest = store.exclusiveAccess(binding.epoch);
        if (!latest)
            return reject('微信通道授权已变更，请重新发送。');
        if (latest.revision !== ownership.revision) {
            return reject('微信通道授权已变更，请重新发送。');
        }
        if (this.runtime.exclusiveRoute(binding, latest)?.route !== route)
            return reject('当前独占接收插件不可用，请在 DSH Web 的通道授权中检查。');
        const mediaNames = options.mediaNames?.slice(0, 12).map(name => name.slice(0, 120)).join('、') || '附件';
        const content = options.media ? `${text}${text ? '\n\n' : ''}［微信附件：${mediaNames}。接收插件可读取文字和附件名称。］` : text;
        const request = {
            requestId, interactionId: conversationId, targetId, kind: store.getInteraction(conversationId) ? 'followup' : 'invocation',
            text: content, attachments: [], waitId: wait?.waitId, stateRef: wait?.prompt.stateRef,
        };
        if (!route.handler) {
            if (!this.runtime.inbox.enqueue(binding, token, { ...key, waitId: request.waitId }, permission, request, accessVersion, route.target.title, permission === 'inbound.auto', { ...trace, outcome: 'queued' })) {
                return reject('当前接收插件的收件箱暂不可用，请重新发送。');
            }
            return true;
        }
        if (this.active.size >= MAX_ACTIVE)
            return reject('微信待处理任务较多，请稍后再试。');
        if (!store.claimInbound({ ...key, waitId: request.waitId }, () => {
            if (!store.getInteraction(conversationId))
                store.createInteraction({ interactionId: conversationId, bindingEpoch: binding.epoch,
                    peerId, targetId, destinationRef: 'owner', title: route.target.title });
            store.putRoute({ ...key, ...trace, targetId, interactionId: conversationId, accessVersion, outcome: 'queued' });
        }))
            return true;
        const previous = this.tails.get(targetId) ?? Promise.resolve();
        const checkOwnership = () => {
            if (store.exclusiveAccess(binding.epoch)?.revision !== latest.revision) {
                throw new ChannelError('permission_denied', '微信独占接收授权已变更。');
            }
        };
        const task = previous.then(() => {
            if (store.exclusiveAccess(binding.epoch)?.revision !== latest.revision)
                return;
            return this.dispatch(route, binding, token, permission, permission === 'inbound.auto', request, checkOwnership);
        }).catch(() => {
            this.ctx.logger.warn('dsh-weixin: exclusive receiver failed to handle an inbound request');
            if (!binding.signal.aborted && store.exclusiveAccess(binding.epoch)?.revision === latest.revision) {
                this.runtime.notify(binding, token, `exclusive:${messageId}`, '当前接收插件处理失败，请稍后重试。', requestId);
            }
        }).finally(() => {
            this.active.delete(task);
            if (this.tails.get(targetId) === task)
                this.tails.delete(targetId);
        });
        this.active.add(task);
        this.tails.set(targetId, task);
        return true;
    }
    async dispatch(route, binding, token, permission, requireAuto, request, checkOwnership) {
        if (!route.handler)
            return;
        const local = new AbortController();
        const signal = AbortSignal.any([local.signal, binding.signal, route.registration.signal, AbortSignal.timeout(30_000)]);
        let replyIndex = 0;
        let waiting = false;
        function checkOpen() {
            signal.throwIfAborted();
            checkOwnership?.();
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
                    const receipt = this.runtime.reply(route, binding, permission, token, `${request.requestId}:${replyIndex++}`, content, checkOwnership, request.requestId);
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
                        const receipt = this.runtime.reply(route, binding, permission, token, `${request.requestId}:${replyIndex++}`, { text: `${wait.taskLabel} · ${wait.text}` }, checkOwnership, request.requestId);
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
