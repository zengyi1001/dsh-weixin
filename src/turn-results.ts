import type { Context } from '@deepseek-ai/cordis'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'

export type ScheduleTurnResult = { reason: string; text?: string }

/** Correlate only complete turns containing one of the source request ids. */
export function findScheduleTurns(
  events: readonly SessionEvent[],
  messageIds: ReadonlySet<string>,
): Map<string, ScheduleTurnResult> {
  const scan = new ScheduleTurnScanner(messageIds)
  for (const event of events) scan.accept(event)
  const results = scan.results
  return results
}

class ScheduleTurnScanner {
  readonly results = new Map<string, ScheduleTurnResult>()
  private activeTurn: number | undefined
  private sourceId: string | undefined
  private ambiguous = false
  private sawOtherUser = false
  private text: string | undefined

  constructor(private readonly messageIds: ReadonlySet<string>) {}

  accept(event: SessionEvent): void {
    if (event.type === 'turn/start') {
      this.activeTurn = event.data.turn
      this.sourceId = undefined
      this.ambiguous = false
      this.sawOtherUser = false
      this.text = undefined
    } else if (event.type === 'user/message') {
      if (this.activeTurn === undefined) return
      const source = (event.data as { source?: { kind?: string } }).source
      if (source?.kind !== 'schedule' || !this.messageIds.has(event.data.id)) {
        // The native scheduler can inject management notices into a reused
        // session alongside its next real reminder.
        const changeNotice = source?.kind === 'schedule' && event.data.content.some(block =>
          block.type === 'text' && block.text.startsWith('[SCHEDULE CHANGE]\n'))
        if (source?.kind === 'user' || source?.kind === 'weixin' || source === undefined || (source.kind === 'schedule' && !changeNotice)) {
          this.sawOtherUser = true
          if (this.sourceId !== undefined) this.ambiguous = true
        }
        return
      }
      if (this.sawOtherUser || this.sourceId !== undefined) this.ambiguous = true
      else this.sourceId = event.data.id
    } else if (event.type === 'assistant/message') {
      if (!this.ambiguous && this.sourceId !== undefined && event.data.turn === this.activeTurn && !event.data.interrupted) {
        this.text = event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('').trim()
      }
    } else if (event.type === 'turn/end') {
      if (!this.ambiguous && this.activeTurn !== undefined && this.sourceId !== undefined && event.data.turn === this.activeTurn
        && !this.results.has(this.sourceId)) {
        const result: ScheduleTurnResult = { reason: event.data.reason.kind }
        if (this.text !== undefined) result.text = this.text
        this.results.set(this.sourceId, result)
      }
      this.activeTurn = undefined
      this.sourceId = undefined
      this.ambiguous = false
      this.sawOtherUser = false
      this.text = undefined
    }
  }
}

type Persistence = Pick<SessionPersistence, 'stat' | 'open'>

const READ_PAGE_SIZE = 256

/** Read the native session log in bounded pages; works for sessions restored after restart. */
export async function readScheduleTurns(
  ctx: Context,
  sessionId: string,
  messageIds: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<Map<string, ScheduleTurnResult>> {
  signal.throwIfAborted()

  const persistence = ctx.get('sessionPersistence') as Persistence | undefined
  if (!persistence) return new Map()
  // A read can observe buffered appends. Require the native Session flush to
  // acknowledge a closed live turn before using its result.
  const agents = ctx.get('agents') as { get?: (id: string) => { session?: { snapshotEvents?: () => readonly SessionEvent[] } } | undefined } | undefined
  const liveAgent = agents?.get?.(sessionId)
  const liveSession = liveAgent?.session
  const liveResults = liveSession?.snapshotEvents ? findScheduleTurns(liveSession.snapshotEvents(), messageIds) : new Map()
  if (liveSession && liveResults.size > 0) {
    const sessions = ctx.get('sessions') as { flush?: (session: NonNullable<typeof liveSession>) => Promise<boolean> } | undefined
    if (!await sessions?.flush?.(liveSession)) return new Map()
    signal.throwIfAborted()
  }

  const snapshot = await persistence.stat(sessionId as SessionId, { signal })
  if (!snapshot) return new Map()
  const reader = await persistence.open(sessionId as SessionId, 'read', { signal })
  try {
    const scanner = new ScheduleTurnScanner(messageIds)
    let offset = 0
    const limit = snapshot.eventCount
    while (limit === undefined || offset < limit) {
      signal.throwIfAborted()
      if ([...messageIds].every(id => scanner.results.has(id))) break
      const length = limit === undefined ? READ_PAGE_SIZE : Math.min(READ_PAGE_SIZE, limit - offset)
      if (length <= 0) break
      const page = await reader.read(offset, length, { signal })
      if (!page.events.length) break
      for (const event of page.events) scanner.accept(event)
      offset += page.events.length
    }
    signal.throwIfAborted()
    return scanner.results
  } finally {
    await reader.close()
  }
}
