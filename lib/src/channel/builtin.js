import { createHash, randomUUID } from 'node:crypto';
import { clawbotCapability } from '../clawbot-capability.js';
/** Separate namespace from capability targets and external channel consumers. */
export const BUILTIN_CLAWBOT_TARGET_ID = clawbotCapability.targetId;
const LEASE_MS = 60_000;
const POLL_MS = 1_000;
const MAX_ACTIVE_CONVERSATIONS = 8;
/** Durable, per-conversation FIFO handoff to the first-party ClawBot consumer. */
export class BuiltinInboxConsumer {
    store;
    bindingEpoch;
    signal;
    handle;
    active = new Set();
    running = new Set();
    waiting = new Map();
    lifetime = new AbortController();
    timer;
    closed = false;
    constructor(store, bindingEpoch, signal, handle) {
        this.store = store;
        this.bindingEpoch = bindingEpoch;
        this.signal = signal;
        this.handle = handle;
        if (signal.aborted)
            this.close();
        else
            signal.addEventListener('abort', () => this.close(), { once: true });
        if (!this.closed) {
            this.timer = setInterval(() => this.wakePending(), POLL_MS);
            this.timer.unref();
            this.wakePending();
        }
    }
    enqueue(message) {
        validateMessage(message);
        if (this.closed)
            return false;
        const requestId = createHash('sha256')
            .update(JSON.stringify(['builtin-clawbot', this.bindingEpoch, message.peerId, message.messageId]))
            .digest('hex');
        const result = this.store.enqueueInbound({
            bindingEpoch: this.bindingEpoch,
            peerId: message.peerId,
            messageId: message.messageId,
            requestId,
            targetId: BUILTIN_CLAWBOT_TARGET_ID,
            interactionId: message.conversationId,
            destinationRef: message.peerId,
            title: clawbotCapability.title,
            linkClawbot: true,
            // Never persist iLink context or transport credentials here.
            payload: { roleId: message.roleId, content: message.content },
        });
        if (result.accepted)
            this.wake({ peerId: message.peerId, interactionId: message.conversationId });
        return result.accepted || result.duplicate;
    }
    /** Stop new work and resolve once any already-started handoffs have settled. */
    close() {
        if (this.closed)
            return;
        this.closed = true;
        this.lifetime.abort();
        clearInterval(this.timer);
        this.timer = undefined;
        this.waiting.clear();
    }
    async settle() {
        while (this.active.size)
            await Promise.allSettled([...this.active]);
    }
    wakePending() {
        if (this.closed)
            return;
        for (const item of this.store.listPendingInboxConversations()) {
            if (item.bindingEpoch === this.bindingEpoch && item.targetId === BUILTIN_CLAWBOT_TARGET_ID)
                this.wake(item);
        }
    }
    wake(scope) {
        if (this.closed)
            return;
        this.waiting.set(scope.interactionId, scope);
        queueMicrotask(() => this.drain());
    }
    drain() {
        if (this.closed)
            return;
        for (const [id, scope] of this.waiting) {
            if (this.active.size >= MAX_ACTIVE_CONVERSATIONS)
                return;
            if (this.running.has(id))
                continue;
            this.waiting.delete(id);
            this.running.add(id);
            const task = this.drainConversation(scope).catch(() => {
                // Work still in the store is visible to the next wake-up.
            }).finally(() => {
                this.running.delete(id);
                this.active.delete(task);
                this.drain();
            });
            this.active.add(task);
        }
    }
    async drainConversation({ peerId, interactionId }) {
        while (!this.closed) {
            const workerId = randomUUID();
            const record = this.store.claimInbox({ bindingEpoch: this.bindingEpoch, peerId, interactionId,
                targetId: BUILTIN_CLAWBOT_TARGET_ID, workerId, leaseMs: LEASE_MS });
            if (!record)
                return;
            try {
                const current = this.store.getInboxClaim({ inboxId: record.inboxId, workerId });
                if (!current || current.bindingEpoch !== this.bindingEpoch || current.targetId !== BUILTIN_CLAWBOT_TARGET_ID
                    || current.peerId !== peerId || current.interactionId !== interactionId)
                    continue;
                const payload = current.payload;
                if (!payload || typeof payload.roleId !== 'string' || !Array.isArray(payload.content) || !payload.content.length) {
                    // Invalid durable payloads cannot be handed off; retry policy will eventually expire them.
                    this.store.releaseInbox({ inboxId: current.inboxId, workerId });
                    return;
                }
                const lease = new AbortController();
                const heartbeat = setInterval(() => {
                    try {
                        if (!this.store.renewInboxLease({ inboxId: current.inboxId, workerId, leaseMs: LEASE_MS }))
                            lease.abort();
                    }
                    catch (error) {
                        lease.abort(error);
                    }
                }, LEASE_MS / 3);
                heartbeat.unref();
                try {
                    await this.handle({ peerId, conversationId: interactionId, roleId: payload.roleId, content: payload.content, requestId: current.requestId }, AbortSignal.any([this.signal, this.lifetime.signal, lease.signal]));
                }
                finally {
                    clearInterval(heartbeat);
                }
                if (!this.store.ackInbox({ inboxId: current.inboxId, workerId }))
                    return;
            }
            catch {
                this.store.releaseInbox({ inboxId: record.inboxId, workerId });
                return;
            }
        }
    }
}
function validateMessage(message) {
    const { content, ...identity } = message;
    for (const [key, value] of Object.entries(identity)) {
        if (typeof value !== 'string' || !value.trim())
            throw new TypeError(`${key} must be a non-empty string`);
    }
    if (message.peerId.length > 512 || message.messageId.length > 512 || message.conversationId.length > 512
        || message.roleId.length > 256 || !content.length)
        throw new TypeError('Invalid built-in ClawBot message');
}
