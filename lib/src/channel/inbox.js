import { createHash, randomUUID } from 'node:crypto';
import { ChannelError } from './delivery.js';
const LEASE_MS = 60_000;
const MAX_WAIT_MS = 24 * 60 * 60_000;
export class InboxRuntime {
    runtime;
    listeners = new Map();
    wakeQueue = new Set();
    timer;
    ownerContexts = new Map();
    closed = false;
    constructor(runtime) {
        this.runtime = runtime;
    }
    close() {
        this.closed = true;
        clearInterval(this.timer);
        this.listeners.clear();
        this.wakeQueue.clear();
        this.ownerContexts.clear();
    }
    enqueue(binding, token, peerMessage, permission, request, accessVersion, title, requireAuto = false, routeTrace) {
        const result = this.runtime.store.enqueueInbound({
            ...peerMessage, interactionId: request.interactionId, targetId: request.targetId,
            title: request.text.trim().slice(0, 80) || title,
            accessVersion, receivePermission: permission, payload: { request, permission, accessVersion, requireAuto }, routeTrace,
        });
        if (result.accepted) {
            const liveEpochs = new Set(this.runtime.bindings().map(item => item.epoch));
            for (const epoch of this.ownerContexts.keys()) {
                if (!liveEpochs.has(epoch))
                    this.ownerContexts.delete(epoch);
            }
            this.ownerContexts.set(binding.epoch, token);
            const route = this.runtime.targets.get(request.targetId);
            if (route)
                this.wake(route);
        }
        return result.accepted || result.duplicate;
    }
    forRoute(route) {
        const { store } = this.runtime;
        return {
            onAvailable: listener => {
                this.runtime.assertRegisteredRoute(route);
                const listeners = this.listeners.get(route) ?? new Set();
                this.listeners.set(route, listeners);
                listeners.add(listener);
                const unsubscribe = () => {
                    listeners.delete(listener);
                    if (!listeners.size && this.listeners.get(route) === listeners)
                        this.listeners.delete(route);
                    route.registration.signal.removeEventListener('abort', unsubscribe);
                    if (!this.listeners.size) {
                        clearInterval(this.timer);
                        this.timer = undefined;
                    }
                };
                route.registration.signal.addEventListener('abort', unsubscribe, { once: true });
                this.timer ??= setInterval(() => this.wakePending(), 1000);
                this.timer.unref();
                return unsubscribe;
            },
            claimNext: async () => {
                this.runtime.assertRegisteredRoute(route);
                for (const binding of this.runtime.bindings()) {
                    const permissions = ['inbound.explicit', 'inbound.auto'].filter(permission => this.runtime.targetAllowed(route, binding, permission));
                    if (!permissions.length)
                        continue;
                    const workerId = randomUUID();
                    const record = store.claimInbox({
                        bindingEpoch: binding.epoch, peerId: binding.auth.ownerId, targetId: route.target.targetId,
                        workerId, leaseMs: LEASE_MS, accessVersion: this.runtime.inboxAccessVersion(route, binding), permissions,
                    });
                    if (record)
                        return this.formatClaim(route, binding, record, workerId);
                }
                return undefined;
            },
            ack: async (token) => {
                const { inboxId, workerId } = this.openClaim(route, token);
                if (!store.ackInbox({ inboxId, workerId }))
                    throw invalidLease();
                this.wakePending();
            },
            release: async (token) => {
                const { inboxId, workerId } = this.openClaim(route, token);
                if (!store.releaseInbox({ inboxId, workerId }))
                    throw invalidLease();
            },
        };
    }
    wake(route) {
        if (this.closed || !this.listeners.has(route) || this.wakeQueue.has(route))
            return;
        this.wakeQueue.add(route);
        queueMicrotask(() => {
            this.wakeQueue.delete(route);
            for (const listener of this.listeners.get(route) ?? []) {
                try {
                    listener();
                }
                catch { /* A notification never consumes an inbox item. */ }
            }
        });
    }
    wakePending() {
        if (this.closed || !this.listeners.size)
            return;
        const bindings = new Map(this.runtime.bindings().map(binding => [binding.epoch, binding]));
        const pending = this.runtime.store.listPendingInboxConversations();
        for (const entry of pending) {
            const binding = bindings.get(entry.bindingEpoch);
            if (!binding || entry.peerId !== binding.auth.ownerId)
                continue;
            const route = this.runtime.targets.get(entry.targetId);
            if (route && this.runtime.inboxAccessVersion(route, binding) === entry.accessVersion
                && entry.receivePermission && this.runtime.targetAllowed(route, binding, entry.receivePermission))
                this.wake(route);
        }
    }
    openClaim(route, token) {
        this.runtime.assertRegisteredRoute(route);
        const [inboxId, workerId, extra] = typeof token === 'string' ? token.split(':') : [];
        if (!inboxId || !workerId || extra !== undefined)
            throw invalidLease();
        const record = this.runtime.store.getInboxClaim({ inboxId, workerId });
        const binding = record && this.runtime.bindings().find(item => item.epoch === record.bindingEpoch);
        if (!record || !binding || record.peerId !== binding.auth.ownerId
            || record.targetId !== route.target.targetId)
            throw invalidLease();
        const payload = record.payload;
        if (payload.accessVersion !== this.runtime.inboxAccessVersion(route, binding)
            || !this.runtime.targetAllowed(route, binding, payload.permission)
            || (payload.requireAuto && !this.runtime.targetAllowed(route, binding, 'inbound.auto')))
            throw invalidLease();
        return { inboxId, workerId, payload };
    }
    formatClaim(route, binding, record, workerId) {
        const { request, permission, accessVersion } = record.payload;
        const claimToken = record.inboxId + ':' + workerId;
        const token = () => this.ownerContexts.get(binding.epoch);
        const validate = () => { this.openClaim(route, claimToken); };
        return {
            claimToken,
            conversationId: request.interactionId,
            requestId: request.requestId,
            weixinUserId: record.peerId,
            text: request.text,
            stateRef: request.stateRef,
            waitId: request.waitId,
            assertCurrent: () => {
                validate();
                if (!this.runtime.targetAllowed(route, binding, 'interaction.reply'))
                    throw invalidLease();
            },
            reply: async ({ idempotencyKey, ...content }) => {
                validate();
                if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim() || idempotencyKey.length > 128) {
                    throw new ChannelError('invalid_idempotency_key', '请提供稳定的回复幂等键。');
                }
                const key = createHash('sha256').update(JSON.stringify(['inbox', request.requestId, idempotencyKey])).digest('hex');
                const queued = this.runtime.reply(route, binding, permission, token(), key, content, validate, request.requestId);
                const completed = await this.runtime.delivery.completed(queued.deliveryId) ?? queued;
                if (completed.status === 'accepted')
                    this.runtime.store.noteRouteReply(binding.epoch, binding.auth.ownerId, request.requestId, content.text, Boolean(content.file), completed.deliveryId);
                return completed;
            },
            requestReply: async (prompt) => {
                validate();
                if (!this.runtime.targetAllowed(route, binding, 'interaction.reply'))
                    throw invalidLease();
                const store = this.runtime.store;
                const waitId = request.requestId + ':question';
                const previous = store.getReplyWait(waitId);
                if (previous && previous.status !== 'waiting')
                    return { waitId, status: previous.status };
                const wait = previous?.prompt ?? normalizePrompt(prompt);
                const queue = () => this.runtime.reply(route, binding, permission, token(), waitId, { text: wait.taskLabel + ' · ' + wait.text }, validate, request.requestId);
                const reply = previous ? queue() : store.commitInboxPrompt({ waitId, interactionId: request.interactionId,
                    targetId: request.targetId, bindingEpoch: binding.epoch, peerId: binding.auth.ownerId, expiresAt: wait.expiresAt,
                    prompt: { ...wait, routing: { permission, accessVersion } } }, queue);
                const delivery = await this.runtime.delivery.completed(reply.deliveryId);
                if (delivery?.status === 'accepted')
                    this.runtime.store.noteRouteReply(binding.epoch, binding.auth.ownerId, request.requestId, wait.taskLabel + ' · ' + wait.text, false, delivery.deliveryId);
                if (delivery?.status === 'blocked') {
                    store.finishReplyWait(waitId, 'cancelled');
                    return { waitId, status: 'cancelled' };
                }
                return { waitId, status: store.getReplyWait(waitId)?.status ?? 'cancelled' };
            },
        };
    }
}
function invalidLease() {
    return new ChannelError('inbox_claim_invalid', '消息领取已失效或权限已变更。');
}
export function normalizePrompt(prompt) {
    const { text, taskLabel, stateRef, expectedAnswers, expiresAt } = prompt;
    if (typeof text !== 'string' || !text.trim() || text.length > 1500 || typeof taskLabel !== 'string' || !taskLabel.trim()
        || taskLabel.length > 80 || (stateRef !== undefined && (typeof stateRef !== 'string' || stateRef.length > 150))
        || (expectedAnswers && (!Array.isArray(expectedAnswers) || expectedAnswers.length > 12
            || expectedAnswers.some(answer => typeof answer !== 'string' || !answer.trim() || answer.length > 80)))
        || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() || expiresAt > Date.now() + MAX_WAIT_MS) {
        throw new ChannelError('invalid_prompt', '待回复的问题或有效期无效。');
    }
    return { text: text.trim(), taskLabel: taskLabel.trim(), stateRef, expectedAnswers, expiresAt };
}
