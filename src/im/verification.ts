import { randomBytes } from 'node:crypto'

const CHALLENGE_TIMEOUT_MS = 120_000

type Challenge = {
  resolve: (code: string) => void
  reject: (error: Error) => void
  signal: AbortSignal
  onAbort: () => void
  timer: ReturnType<typeof setTimeout>
}

/** In-memory, single-use PIN challenges for desktop clients that cannot answer connector prompts. */
export class PinVerification {
  private readonly challenges = new Map<string, Challenge>()

  /** Reject and remove every pending challenge when the owning plugin unloads. */
  close(): void {
    for (const challenge of [...this.challenges.values()]) challenge.reject(new Error('微信验证已取消。'))
  }

  ask(signal: AbortSignal, notify: (notice: { url: string; code: string; message: string }) => void,
    url: string, retry: boolean): Promise<string> {
    signal.throwIfAborted()
    const id = randomBytes(16).toString('hex')
    const challengeCode = `wx-pin-${id}${retry ? '-retry' : ''}`
    return new Promise<string>((resolve, reject) => {
      let settled = false
      const finish = (error?: Error, code?: string): void => {
        if (settled) return
        settled = true
        const challenge = this.challenges.get(id)
        if (challenge) {
          clearTimeout(challenge.timer)
          signal.removeEventListener('abort', challenge.onAbort)
          this.challenges.delete(id)
        }
        if (error) reject(error)
        else resolve(code!)
      }
      const onAbort = (): void => finish(signal.reason instanceof Error ? signal.reason : new Error('微信验证已取消。'))
      const timer = setTimeout(() => finish(new Error('微信验证输入超时，请重新扫码。')), CHALLENGE_TIMEOUT_MS)
      this.challenges.set(id, { resolve: code => finish(undefined, code), reject: error => finish(error), signal, onAbort, timer })
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) onAbort()
      if (!settled) {
        try { notify({ url, code: challengeCode, message: '输入手机微信显示的数字' }) }
        catch (error) { finish(error instanceof Error ? error : new Error('无法显示微信验证提示。')) }
      }
    })
  }

  /** Resolve one live challenge once; malformed codes and stale ids leave it pending. */
  submit(id: unknown, code: unknown): boolean {
    if (typeof id !== 'string' || !/^[a-f0-9]{32}$/u.test(id) || typeof code !== 'string' || !/^\d{6}$/u.test(code)) return false
    const challenge = this.challenges.get(id)
    if (!challenge || challenge.signal.aborted) return false
    challenge.resolve(code)
    return true
  }
}
