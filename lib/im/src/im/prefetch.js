/** Bounded, account-scoped inbound media prefetching. */
const CONCURRENCY = 3;
const MAX_QUEUED_PREFETCH = 6;
const MAX_TRACKED = 12;
/** Shares downloads between warm() and get(), with bounded queued and retained work. */
export class MediaPrefetch {
    media;
    controller = new AbortController();
    signal;
    tasks = new Map();
    queue = [];
    activeWork = new Set();
    active = 0;
    stopped;
    constructor(media, signal) {
        this.media = media;
        this.signal = AbortSignal.any([signal, this.controller.signal]);
        if (signal.aborted)
            void this.stop();
        else
            signal.addEventListener('abort', () => void this.stop(), { once: true });
    }
    /** Schedule a small look-ahead window. Overflow is skipped to cap retained messages. */
    warm(messages) {
        if (this.signal.aborted)
            return;
        for (const message of messages) {
            if (!this.hasMedia(message))
                continue;
            const key = this.key(message);
            if (this.tasks.has(key) || this.queuedPrefetches() >= MAX_QUEUED_PREFETCH)
                continue;
            this.enqueue(message, false);
        }
    }
    /** Return the shared conversion promise, scheduling on demand when it was not warmed. */
    get(message) {
        if (this.signal.aborted)
            return Promise.reject(this.abortError());
        const key = this.key(message);
        const existing = this.tasks.get(key);
        if (existing) {
            existing.requested = true;
            if (!existing.started) {
                const index = this.queue.indexOf(existing);
                if (index !== -1) {
                    this.queue.splice(index, 1);
                    this.queue.unshift(existing);
                }
                this.pump();
            }
            return existing.promise;
        }
        const quoteId = message.item_list?.find((item) => item.ref_msg)?.ref_msg?.svr_id;
        const dependency = quoteId ? this.tasks.get(String(quoteId))?.promise.catch(() => undefined) : undefined;
        const quoted = message.item_list?.find((item) => item.ref_msg)?.ref_msg?.message_item;
        if (!this.hasMedia(message) && !(quoted?.type && quoted.type !== 1)) {
            return dependency ? dependency.then(() => this.runDirect(message)) : this.runDirect(message);
        }
        if (!dependency)
            return this.enqueue(message, true).promise;
        return dependency.then(() => {
            this.signal.throwIfAborted();
            return this.enqueue(message, true).promise;
        });
    }
    /** Drop references to messages after delivery; in-flight conversions may finish harmlessly. */
    release(messages) {
        for (const message of messages) {
            const key = this.key(message);
            const task = this.tasks.get(key);
            if (!task)
                continue;
            this.tasks.delete(key);
            task.controller.abort();
            if (!task.started) {
                const index = this.queue.indexOf(task);
                if (index !== -1)
                    this.queue.splice(index, 1);
                task.reject(this.abortError('Prefetch released'));
            }
        }
    }
    /** Abort active downloads and release all queued or cached message references. */
    stop() {
        return (this.stopped ??= Promise.resolve().then(async () => {
            this.controller.abort();
            for (const task of this.queue.splice(0))
                task.reject(this.abortError());
            this.tasks.clear();
            await Promise.allSettled([...this.activeWork]);
        }));
    }
    enqueue(message, requested) {
        let resolve;
        let reject;
        const promise = new Promise((yes, no) => {
            resolve = yes;
            reject = no;
        });
        // Warm-only promises may complete before get() asks for them.
        void promise.catch(() => { });
        const task = {
            message,
            key: this.key(message),
            promise,
            resolve,
            reject,
            requested,
            started: false,
            settled: false,
            controller: new AbortController(),
        };
        this.tasks.set(task.key, task);
        if (requested)
            this.queue.unshift(task);
        else
            this.queue.push(task);
        this.trimTracked();
        this.pump();
        return task;
    }
    trimTracked() {
        while (this.tasks.size > MAX_TRACKED) {
            const candidate = [...this.tasks.values()].find((task) => task.settled) ??
                [...this.tasks.values()].find((task) => !task.started && !task.requested);
            if (!candidate)
                return;
            this.tasks.delete(candidate.key);
            const index = this.queue.indexOf(candidate);
            if (index !== -1)
                this.queue.splice(index, 1);
            candidate.reject(this.abortError('Prefetch window advanced'));
        }
    }
    pump() {
        while (!this.signal.aborted && this.active < CONCURRENCY && this.queue.length) {
            const task = this.queue.shift();
            task.started = true;
            this.active++;
            const signal = AbortSignal.any([this.signal, task.controller.signal]);
            const work = this.media(task.message, signal)
                .then(task.resolve, task.reject)
                .finally(() => {
                task.settled = true;
                this.active--;
                this.activeWork.delete(work);
                this.pump();
            });
            this.activeWork.add(work);
        }
    }
    runDirect(message) {
        const result = this.media(message, this.signal);
        const work = result
            .then(() => undefined, () => undefined)
            .finally(() => this.activeWork.delete(work));
        this.activeWork.add(work);
        return result;
    }
    key(message) {
        return String(message.message_id);
    }
    hasMedia(message) {
        return (message.item_list?.some((item) => item.type === 2 || item.type === 3 || item.type === 4 || item.type === 5) ?? false);
    }
    queuedPrefetches() {
        return this.queue.filter((task) => !task.requested).length;
    }
    abortError(message = 'Media prefetch stopped') {
        return this.signal.reason instanceof Error
            ? this.signal.reason
            : Object.assign(new Error(message), { name: 'AbortError' });
    }
}
