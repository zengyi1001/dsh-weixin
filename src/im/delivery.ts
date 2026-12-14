import type { Batch, Journal, Original } from './journal.js'
import type { InboundMessage } from '../ilink.js'

type Stage = 'busy' | 'idle' | 'interrupted'
type Hooks = {
  deliver(batch: Batch): Promise<void>
  stage(id: string): Stage
  busy?(): boolean
  warm?(messages: Original[]): void
  failed(error: unknown): void
  retry(error: unknown): void
}

/** Never hold the IM waterfall open waiting for another message or for an agent. */
export class Delivery {
  private timer?: NodeJS.Timeout
  private active = new Map<boolean, Promise<void>>()
  private stopped = false
  private blockedUntil = [0, 0]
  constructor(
    private journal: Journal,
    private windowMs: number,
    private hooks: Hooks,
    private windows: Parameters<Journal['take']>[3] = {},
  ) {}
  accept(messages: InboundMessage[], cursor?: string) {
    if (this.stopped) return
    try {
      const inserted = this.journal.accept(
        messages,
        cursor,
        !!this.journal.waiting || this.active.has(false) || !!(this.windowMs && this.hooks.busy?.()),
        Date.now(),
        this.windowMs > 0,
      )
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
    this.timer = setTimeout(() => this.pump(), ms)
  }
  private pump() {
    if (this.stopped) return
    clearTimeout(this.timer)
    try {
      let delay = Infinity
      for (const control of [true, false]) {
        if (this.active.has(control)) continue
        const blocked = this.blockedUntil[Number(control)] - Date.now()
        if (blocked > 0) {
          delay = Math.min(delay, blocked)
          continue
        }
        const waiting = !control && this.journal.waiting
        if (waiting) {
          const stage = this.hooks.stage(waiting)
          if (stage === 'busy') {
            delay = Math.min(delay, 150)
            continue
          }
          this.journal.finish(waiting, stage === 'interrupted')
        }
        if (!control && this.windowMs && this.journal.count && this.hooks.busy?.()) {
          delay = Math.min(delay, 150)
          continue
        }
        const batch = this.journal.take(control, this.windowMs, Date.now(), this.windows)
        if (typeof batch === 'number') {
          delay = Math.min(delay, batch)
          continue
        }
        if (!batch) continue
        const task = this.hooks
          .deliver(batch)
          .then(
            () => {
              this.journal.admitted(batch.id, !control && this.windowMs > 0)
            },
            (error) => {
              if (this.stopped) return
              this.hooks.retry(error)
              this.blockedUntil[Number(control)] = Date.now() + 2000
            },
          )
          .catch((error) => this.fail(error))
          .finally(() => {
            this.active.delete(control)
            this.schedule(0)
          })
        this.active.set(control, task)
      }
      if (Number.isFinite(delay)) this.schedule(delay)
    } catch (error) {
      this.fail(error)
    }
  }
  async stop() {
    this.stopped = true
    clearTimeout(this.timer)
    await Promise.allSettled(this.active.values())
  }
}
