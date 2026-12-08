import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Context } from '@deepseek-ai/cordis'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import type { ScheduleService, ScheduleDeliveryHistoryPage } from '@deepseek-ai/dsh-schedule'
import type { DeliveryReceipt } from 'dsh-weixin/channel'
import { readScheduleTurns } from './turn-results.js'

type TurnResult = { reason: string; text?: string }
type Notification = { text: string; idempotencyKey: string; retryIfUnsent: true }
type ScheduleRow = Awaited<ReturnType<ScheduleService['catalog']>>[number]
type DeliveryRecord = ScheduleDeliveryHistoryPage['records'][number]
export type AttachScheduleNotificationsOptions = {
  ctx: Context
  schedule: Pick<ScheduleService, 'catalog' | 'history'>
  profileDir: string
  approvedGrant: () => string | undefined
  send: (message: Notification) => DeliveryReceipt
  delivery: (id: string) => DeliveryReceipt | undefined
  reportError?: (message: string) => void
  now?: () => number
  intervalMs?: number
  readTurns?: typeof readScheduleTurns
}

const RECENT_MS = 2 * 60 * 60_000
const POLL_MS = 15_000
const MAX_TEXT = 2000
const RETENTION_MS = 30 * 24 * 60 * 60_000
type StoredNotice = { notice_key: string; body: string; state: string; delivery_id: string | null }
type ObservedRun = { notice_key: string; session_id: string; message_id: string; titles: string; delivered_at: string }

function digest(sessionId: string, messageId: string): string {
  return createHash('sha256').update(JSON.stringify([sessionId, messageId])).digest('hex')
}

function cleanText(value: string): string {
  return value
    .replace(/\b(?:Bearer\s+)[A-Za-z0-9._~+/-]+=*/giu, '[凭据已隐藏]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{12,})\b/giu, '[凭据已隐藏]')
    .replace(/([?&](?:token|api[_-]?key|secret|password|auth)=)[^\s&#]+/giu, '$1[已隐藏]')
}

function boundedResponse(text: string): string {
  const clean = cleanText(text).trim()
  if (clean.length <= 1450) return clean
  // Reserve room for a few source URLs so truncation does not discard citations.
  const urls = [...clean.matchAll(/https?:\/\/[^\s<>"')\]]+/giu)].map(m => m[0]).filter((u, i, all) => all.indexOf(u) === i).slice(0, 5)
  const head = clean.slice(0, Math.max(0, 1300 - urls.join('\n').length))
  return `${head.trimEnd()}…${urls.length ? `\n来源：\n${urls.join('\n')}` : ''}`.slice(0, 1450)
}

function safeReason(reason: string): string {
  const labels: Record<string, string> = { completed: '已完成', 'max-tokens': '已达到回复长度限制', aborted: '已取消', blocked: '执行被阻止', error: '执行未能完成', interrupted: '执行已中断', forked: '执行已分叉' }
  return labels[reason] ?? '执行未能完成'
}

function titleOf(row: ScheduleRow): string {
  return typeof row.title === 'string' && row.title.trim() ? row.title.trim().slice(0, 100) : '定时任务'
}

function formatNotice(rows: Array<{ task: string; deliveredAt: string; result: TurnResult }>): string {
  const parts = rows.map(({ task, deliveredAt, result }) => {
    const time = new Date(deliveredAt).toLocaleString('zh-CN', { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, hour12: false })
    const response = result.text ? boundedResponse(result.text) : safeReason(result.reason)
    return `【${task}】${time}\n${response}`
  })
  let body = parts.join('\n\n')
  if (body.length > 1880) {
    body = parts.map((part, i) => i === 0 ? part.slice(0, 1300) : `【${rows[i].task}】${safeReason(rows[i].result.reason)}`).join('\n\n').slice(0, 1880)
  }
  return `定时任务执行结果\n\n${body}`.slice(0, MAX_TEXT)
}

/** Durable grouped outbox for completed schedule turns. */
export function attachScheduleNotifications(options: AttachScheduleNotificationsOptions): { wake(): void; close(): Promise<void> } {
  const now = options.now ?? Date.now
  const readTurns = options.readTurns ?? readScheduleTurns
  const dir = join(options.profileDir, 'dsh-schedule-weixin')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(dir, 'notifications.sqlite'))
  db.exec(`PRAGMA busy_timeout=1000;
    CREATE TABLE IF NOT EXISTS notices (
      notice_key TEXT PRIMARY KEY, session_id TEXT NOT NULL, message_id TEXT NOT NULL,
      grant_id TEXT NOT NULL, body TEXT NOT NULL, delivery_id TEXT,
      state TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS observed_runs (
      notice_key TEXT PRIMARY KEY, session_id TEXT NOT NULL, message_id TEXT NOT NULL,
      grant_id TEXT NOT NULL, titles TEXT NOT NULL, delivered_at TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS notices_state ON notices(state, created_at);`)
  let timer: ReturnType<typeof setTimeout> | undefined
  let running: Promise<void> | undefined
  let activeController: AbortController | undefined
  let closed = false
  let reported = false

  const report = () => { if (!reported) { reported = true; try { options.reportError?.('schedule result notification scan failed') } catch {} } }

  function attemptNotice(notice: StoredNotice, grant: string): void {
    if (closed || options.approvedGrant() !== grant) return
    if (notice.state === 'queued' || notice.state === 'in_flight') {
      const receipt = notice.delivery_id ? options.delivery(notice.delivery_id) : undefined
      if (!receipt || receipt.status === 'queued' || receipt.status === 'in_flight') return
      db.prepare('UPDATE notices SET state=? WHERE notice_key=?').run(receipt.status, notice.notice_key)
      return
    }
    try {
      const receipt = options.send({ text: notice.body, idempotencyKey: `schedule-result:${notice.notice_key}`, retryIfUnsent: true })
      db.prepare('UPDATE notices SET delivery_id=?,state=? WHERE notice_key=?').run(receipt.deliveryId, receipt.status, notice.notice_key)
    } catch {
      // Retain the original body and key for an authorized retry.
      db.prepare('UPDATE notices SET state=? WHERE notice_key=?').run('blocked', notice.notice_key)
    }
  }

  async function scan(): Promise<void> {
    if (closed) return
    db.prepare('DELETE FROM notices WHERE created_at < ?').run(now() - RETENTION_MS)
    db.prepare('DELETE FROM observed_runs WHERE created_at < ?').run(now() - RETENTION_MS)
    const grant = options.approvedGrant()
    if (!grant) return
    // An already captured result can finish delivery even if its Schedule
    // history was pruned or the task was removed in the meantime.
    const pending = db.prepare("SELECT notice_key,body,state,delivery_id FROM notices WHERE grant_id=? AND state IN ('pending','blocked','queued','in_flight') ORDER BY created_at")
      .all(grant) as StoredNotice[]
    for (const notice of pending) attemptNotice(notice, grant)
    const tasks = await options.schedule.catalog()
    if (closed) return
    const known = new Set((db.prepare('SELECT notice_key FROM notices').all() as { notice_key: string }[]).map(row => row.notice_key))
    const groups = new Map<string, Map<string, { record: DeliveryRecord; tasks: string[] }>>()
    const cutoff = now() - RECENT_MS
    for (const task of tasks) {
      const lastDeliveryAt = Date.parse(task.lastDelivery?.deliveredAt ?? '')
      if (!Number.isFinite(lastDeliveryAt) || lastDeliveryAt < cutoff) continue
      let before: string | undefined
      for (let pageNo = 0; pageNo < 20; pageNo++) {
        const page = await options.schedule.history({ id: task.id, limit: 100, ...(before ? { before: before as MessageId } : {}) })
        if (closed) return
        if (!('records' in page)) break
        let older = false
        for (const record of page.records) {
          const at = Date.parse(record.deliveredAt)
          if (!Number.isFinite(at) || at < cutoff) { older = true; continue }
          if (!record.targetSessionId) continue
          const key = record.targetSessionId
          if (known.has(digest(key, record.messageId))) continue
          const batch = groups.get(key) ?? new Map()
          const prior = batch.get(record.messageId)
          if (prior) { if (!prior.tasks.includes(titleOf(task))) prior.tasks.push(titleOf(task)) }
          else batch.set(record.messageId, { record, tasks: [titleOf(task)] })
          groups.set(key, batch)
        }
        if (!page.nextBefore || older) break
        before = page.nextBefore
      }
    }
    for (const [sessionId, records] of groups) {
      if (closed || options.approvedGrant() !== grant) return
      const observe = db.prepare(`INSERT INTO observed_runs (notice_key,session_id,message_id,grant_id,titles,delivered_at,created_at)
        VALUES (?,?,?,?,?,?,?) ON CONFLICT(notice_key) DO UPDATE SET titles=excluded.titles
        WHERE observed_runs.grant_id=excluded.grant_id AND observed_runs.titles!=excluded.titles`)
      for (const [messageId, info] of records) {
        observe.run(digest(sessionId, messageId), sessionId, messageId, grant, info.tasks.join('、'), info.record.deliveredAt, now())
      }
    }

    // Keep following an observed occurrence after it leaves the history
    // discovery window, including when a long-running Session is restarted.
    const waitingBySession = new Map<string, ObservedRun[]>()
    const observed = db.prepare('SELECT notice_key,session_id,message_id,titles,delivered_at FROM observed_runs WHERE grant_id=?')
      .all(grant) as ObservedRun[]
    for (const run of observed) {
      const waiting = waitingBySession.get(run.session_id) ?? []
      waiting.push(run)
      waitingBySession.set(run.session_id, waiting)
    }
    for (const [sessionId, waiting] of waitingBySession) {
      if (closed || options.approvedGrant() !== grant) return
      const ids = new Set(waiting.map(run => run.message_id))
      activeController = new AbortController()
      let results: Map<string, TurnResult>
      try { results = await readTurns(options.ctx, sessionId, ids, AbortSignal.any([activeController.signal, AbortSignal.timeout(30_000)])) }
      finally { activeController = undefined }
      // Only records represented by a closed turn become durable notices.
      for (const run of waiting) {
        if (closed || options.approvedGrant() !== grant) return
        const result = results.get(run.message_id)
        if (!result) continue
        const visibleResult = result.reason === 'completed' ? result : { reason: result.reason }
        const body = result.reason === 'forked' ? '' : formatNotice([{ task: run.titles, deliveredAt: run.delivered_at, result: visibleResult }])
        const state = body ? 'pending' : 'unknown'
        const staged = db.prepare('INSERT OR IGNORE INTO notices (notice_key,session_id,message_id,grant_id,body,state,created_at) VALUES (?,?,?,?,?,?,?)')
          .run(run.notice_key, sessionId, run.message_id, grant, body, state, now())
        db.prepare('DELETE FROM observed_runs WHERE notice_key=? AND grant_id=?').run(run.notice_key, grant)
        if (body && staged.changes === 1) attemptNotice({ notice_key: run.notice_key, body, state, delivery_id: null }, grant)
      }
    }
  }

  function schedule(delay: number): void {
    if (closed) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => { timer = undefined; wake() }, delay)
    timer.unref()
  }
  function wake(): void {
    if (closed) return
    if (timer) { clearTimeout(timer); timer = undefined }
    if (running) return
    running = scan().catch(report).finally(() => { running = undefined; if (!closed) schedule(options.intervalMs ?? POLL_MS) })
  }
  wake()
  return {
    wake,
    async close() { closed = true; if (timer) clearTimeout(timer); timer = undefined; activeController?.abort(); await running; db.close() },
  }
}
