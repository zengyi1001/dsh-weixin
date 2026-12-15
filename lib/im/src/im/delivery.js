/** Persist and acknowledge inbound events without coupling delivery to agent state. */
export class Delivery {
    journal;
    windowMs;
    hooks;
    windows;
    timer;
    active;
    stopped = false;
    retryAt = 0;
    constructor(journal, windowMs, hooks, windows = {}) {
        this.journal = journal;
        this.windowMs = windowMs;
        this.hooks = hooks;
        this.windows = windows;
    }
    accept(messages, cursor) {
        if (this.stopped)
            return;
        try {
            const inserted = this.journal.accept(messages, cursor);
            this.hooks.warm?.(inserted);
            this.pump();
        }
        catch (error) {
            this.fail(error);
        }
    }
    fail(error) {
        if (this.stopped)
            return;
        this.stopped = true;
        clearTimeout(this.timer);
        this.hooks.failed(error);
    }
    schedule(ms) {
        if (this.stopped)
            return;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.pump(), Math.max(0, ms));
    }
    pump() {
        if (this.stopped)
            return;
        clearTimeout(this.timer);
        try {
            if (this.active)
                return;
            const wait = this.retryAt - Date.now();
            if (wait > 0)
                return this.schedule(wait);
            const result = this.journal.take(this.windowMs, Date.now(), this.windows);
            if (typeof result === 'number')
                return this.schedule(result);
            if (!result)
                return;
            this.active = this.dispatch(result)
                .catch((error) => this.fail(error))
                .finally(() => {
                this.active = undefined;
                if (!this.stopped)
                    this.schedule(0);
            });
        }
        catch (error) {
            this.fail(error);
        }
    }
    async dispatch(candidate) {
        const { batch, send } = await this.hooks.prepare(candidate);
        if (this.stopped)
            return;
        this.journal.freeze(batch);
        try {
            await send();
        }
        catch (error) {
            if (this.stopped)
                return;
            this.hooks.retry(error);
            this.retryAt = Date.now() + 2000;
            return;
        }
        this.journal.admitted(batch.id);
        this.retryAt = 0;
    }
    async stop() {
        this.stopped = true;
        clearTimeout(this.timer);
        if (this.active)
            await Promise.allSettled([this.active]);
    }
}
