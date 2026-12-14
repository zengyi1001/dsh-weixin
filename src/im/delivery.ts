import type { Batch, Journal, Original } from './journal.js'
import type { InboundMessage } from '../ilink.js'

type Hooks = {
  prepare(batch: Batch): Promise<{ batch: Batch; send(): Promise<void> }>
  warm?(messages: Original[]): void
  failed(error: unknown): void
  retry(error: unknown): void
}

/** Persist and acknowledge inbound events without coupling delivery to agent state. */
export class Delivery {
  private timer?: NodeJS.Timeout
  private active?: Promise<void>
  private stopped = false
  private retryAt = 0
  constructor(
    private journal: Journal,
    private windowMs: number,
    private hooks: Hooks,
    private windows: Parameters<Journal['take']>[2] = {},
  ) {}
  accept(messages: InboundMessage[], cursor?: string) {
    if (this.stopped) return
    try {
      const inserted = this.journal.accept(messages, cursor)
      this.hooks.warm?.(inserted)
      this.pump()
    } catch (error) {
      this.fail(error)
    }
  }
  private fail(error: unknown) {
    if (this.stopped) return
    this.stopped = true
    clearTimeout(this.timer)
    this.hooks.failed(error)
  }
  private schedule(ms: number) {
    if (this.stopped) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.pump(), Math.max(0, ms))
  }
  private pump() {
    if (this.stopped) return
    clearTimeout(this.timer)
    try {
      if (this.active) return
      const wait = this.retryAt - Date.now()
      if (wait > 0) return this.schedule(wait)
      const result = this.journal.take(this.windowMs, Date.now(), this.windows)
      if (typeof result === 'number') return this.schedule(result)
      if (!result) return
      this.active = this.dispatch(result)
        .catch((error) => this.fail(error))
        .finally(() => {
          this.active = undefined
          if (!this.stopped) this.schedule(0)
        })
    } catch (error) {
      this.fail(error)
    }
  }
  private async dispatch(candidate: Batch) {
    const { batch, send } = await this.hooks.prepare(candidate)
    if (this.stopped) return
    this.journal.freeze(batch)
    try {
      await send()
    } catch (error) {
      if (this.stopped) return
      this.hooks.retry(error)
      this.retryAt = Date.now() + 2000
      return
    }
    this.journal.admitted(batch.id)
    this.retryAt = 0
  }
  async stop() {
    this.stopped = true
    clearTimeout(this.timer)
    if (this.active) await Promise.allSettled([this.active])
  }
}
