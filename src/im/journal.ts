import { DatabaseSync } from 'node:sqlite'
import { closeSync, mkdirSync, openSync, chmodSync } from 'node:fs'
import { dirname } from 'node:path'
import type { InboundMessage } from '../ilink.js'

export type ResourceRecord = { id: string; size: number; mime: string; expiresAt: number; digest: string }
export type Original = InboundMessage & { message_id: string; context_token: string }
export type Batch = { id: string; originals: Original[]; control: boolean }
type Row = {
  id: string
  payload: string
  kind: string
  arrived: number
  groupId: string | null
  burst: number
}
const retained = 2048

function classify(m: InboundMessage) {
  const items = m.item_list ?? []
  const text =
    items.length === 1 && items[0]?.type === 1 && !items[0].ref_msg ? items[0].text_item?.text?.trim() : ''
  if (text?.startsWith('/')) return /^\/(approve|deny|stop)(?:\s|$)/iu.test(text) ? 'control' : 'command'
  if (items.some((i) => i.type === 3)) return 'voice'
  if (items.some((i) => i.type === 2 || i.type === 4 || i.type === 5)) return 'attachment'
  return 'normal'
}

/** One owner per database. Freeze membership before I/O so retries use the same IM event key. */
export class Journal {
  private db: DatabaseSync
  constructor(
    path: string,
    private owner: string,
    bot: string,
    cursor = '',
  ) {
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      closeSync(openSync(path, 'a', 0o600))
      chmodSync(path, 0o600)
    }
    this.db = new DatabaseSync(path)
    try {
      this.db.exec(`
        PRAGMA synchronous=FULL;
        PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS checkpoint (singleton INTEGER PRIMARY KEY CHECK(singleton=1), owner TEXT, bot TEXT, cursor TEXT, burst INTEGER);
        CREATE TABLE IF NOT EXISTS inbox (seq INTEGER PRIMARY KEY, id TEXT UNIQUE, payload TEXT, kind TEXT, arrived INTEGER, groupId TEXT, burst INTEGER, state TEXT);
        CREATE TABLE IF NOT EXISTS resources (id TEXT PRIMARY KEY, size INTEGER, mime TEXT, expiresAt INTEGER, digest TEXT);
        CREATE TABLE IF NOT EXISTS replies (seq INTEGER PRIMARY KEY, id TEXT UNIQUE, token TEXT);
        CREATE INDEX IF NOT EXISTS queued ON inbox(state,seq);
      `)
      this.db.prepare('INSERT OR IGNORE INTO checkpoint VALUES(1,?,?,?,0)').run(owner, bot, cursor)
      if (!this.db.prepare('SELECT 1 FROM checkpoint WHERE owner=? AND bot=?').get(owner, bot))
        throw new Error('微信收件记录与账号不匹配')
    } catch (err) {
      this.db.close()
      throw err
    }
  }
  close() {
    this.db.close()
  }
  private transaction<T>(action: () => T) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = action()
      this.db.exec('COMMIT')
      return result
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }
  resources() {
    return this.db.prepare('SELECT * FROM resources').all() as unknown as ResourceRecord[]
  }
  storeResource(entry: ResourceRecord) {
    this.db
      .prepare('INSERT INTO resources VALUES(?,?,?,?,?)')
      .run(entry.id, entry.size, entry.mime, entry.expiresAt, entry.digest)
  }
  removeResource(id: string) {
    this.db.prepare('DELETE FROM resources WHERE id=?').run(id)
  }
  replies(): [string, string][] {
    return this.db
      .prepare('SELECT id,token FROM replies ORDER BY seq')
      .all()
      .map((r) => [String(r.id), String(r.token)])
  }
  get cursor() {
    return this.db.prepare('SELECT cursor FROM checkpoint').get()!.cursor as string
  }
  get waiting() {
    return this.db.prepare("SELECT id FROM inbox WHERE state='waiting' ORDER BY seq LIMIT 1").get()?.id as
      | string
      | undefined
  }
  get count() {
    return Number(
      this.db.prepare("SELECT count(*) AS n FROM inbox WHERE state IN ('queued','waiting')").get()!.n,
    )
  }

  /** Messages that can be downloaded before delivery freezes a batch. */
  pending(limit = 9): Original[] {
    return (
      this.db
        .prepare("SELECT payload FROM inbox WHERE state='queued' AND groupId IS NULL ORDER BY seq LIMIT ?")
        .all(Math.max(0, limit)) as { payload: string }[]
    ).map((r) => JSON.parse(r.payload) as Original)
  }

  accept(
    messages: InboundMessage[],
    cursor: string | undefined,
    busy: boolean,
    now = Date.now(),
    batching = true,
  ): Original[] {
    const inserted: Original[] = []
    if (!messages.length && (cursor === undefined || cursor === this.cursor)) return inserted
    this.transaction(() => {
      let burst = Number(this.db.prepare('SELECT burst FROM checkpoint').get()!.burst)
      const insert = this.db.prepare(
        "INSERT OR IGNORE INTO inbox(id,payload,kind,arrived,burst,state) VALUES(?,?,?,?,?,'queued')",
      )
      // A command advances the boundary. Positive numbers identify follow-up bursts;
      // nonpositive numbers identify messages that arrived while idle.
      for (const m of messages) {
        if (
          m.group_id ||
          m.from_user_id !== this.owner ||
          (m.message_type !== undefined && m.message_type !== 1) ||
          !m.context_token
        )
          continue
        const id = String(m.message_id || m.client_id || '')
        if (!id || id.includes('|')) continue
        const kind = classify(m)
        const data = JSON.stringify({ ...m, message_id: id, create_time_ms: m.create_time_ms || now })
        if (!insert.run(id, data, kind, now, busy && batching ? burst + 1 : -burst).changes) continue
        inserted.push(JSON.parse(data) as Original)
        if (kind === 'command' || kind === 'control') {
          burst++
        }
      }
      this.db.prepare('UPDATE checkpoint SET cursor=?,burst=?').run(cursor ?? this.cursor, burst)
    })
    return inserted
  }

  /** Return the remaining quiet period or freeze the next batch for delivery. */
  take(
    control: boolean,
    windowMs: number,
    now = Date.now(),
    options: { attachmentDebounceMs?: number; voiceDebounceMs?: number; maxDebounceMs?: number } = {},
  ): Batch | number | undefined {
    const attachmentDebounceMs = options.attachmentDebounceMs ?? 6000
    const voiceDebounceMs = options.voiceDebounceMs ?? 3000
    const maxDebounceMs = options.maxDebounceMs ?? 15000
    const quietMs = (kind: string) => {
      if (!windowMs || kind === 'command' || kind === 'control') return 0
      if (kind === 'voice') return voiceDebounceMs
      if (kind === 'attachment' || kind === 'image') return attachmentDebounceMs
      return windowMs
    }
    const boundary = (burst: number) => (burst > 0 ? burst - 1 : -burst)
    const rows = this.db
      .prepare(
        `SELECT * FROM inbox WHERE state='queued' AND kind ${control ? '=' : '!='} 'control' ORDER BY seq LIMIT 32`,
      )
      .all() as unknown as Row[]
    const first = rows[0]
    if (!first) return
    const selected: Row[] = []
    let bytes = 0,
      media = 0
    for (const row of rows) {
      if (first.groupId) {
        if (row.groupId !== first.groupId) break
      } else {
        if (
          row.groupId ||
          (selected.length && (!windowMs || control || row.kind === 'command' || first.kind === 'command'))
        )
          break
        if (selected.length) {
          const prev = selected.at(-1)!
          if (boundary(row.burst) !== boundary(first.burst) || row.arrived - first.arrived >= maxDebounceMs)
            break
          // Follow-ups received during the same running turn may span a quiet period.
          if ((prev.burst <= 0 || row.burst <= 0) && row.arrived - prev.arrived >= quietMs(prev.kind)) break
        }
        const items = (JSON.parse(row.payload) as Original).item_list ?? []
        bytes += Buffer.byteLength(row.payload)
        media += items.filter(
          (i) => i.type !== 1 || (i.ref_msg?.message_item?.type && i.ref_msg.message_item.type !== 1),
        ).length
        if (selected.length && (media > 9 || bytes > 96 * 1024)) break
      }
      selected.push(row)
    }
    const last = selected.at(-1)!
    const debounce = quietMs(last.kind)
    if (
      !first.groupId &&
      debounce > 0 &&
      selected.length === rows.length &&
      selected.length < 32 &&
      media < 9
    ) {
      const delay = Math.min(last.arrived + debounce, first.arrived + maxDebounceMs) - now
      if (delay > 0) return delay
    }
    if (!first.groupId)
      this.transaction(() => {
        const freeze = this.db.prepare('UPDATE inbox SET groupId=? WHERE id=?')
        for (const row of selected) freeze.run(last.id, row.id)
        const latest = JSON.parse(last.payload) as Original
        this.db
          .prepare('INSERT OR REPLACE INTO replies(id,token) VALUES(?,?)')
          .run(last.id, latest.context_token)
        this.db.exec(
          'DELETE FROM replies WHERE seq <= (SELECT seq FROM replies ORDER BY seq DESC LIMIT 1 OFFSET 128)',
        )
      })
    return { id: last.id, originals: selected.map((r) => JSON.parse(r.payload) as Original), control }
  }

  /** DSH owns the durable event now. Never replay admitted work, even if the host restarts mid-turn. */
  admitted(id: string, wait: boolean) {
    this.transaction(() => {
      this.db
        .prepare(
          "UPDATE inbox SET payload=NULL,state=CASE WHEN id=? AND ? THEN 'waiting' ELSE 'done' END WHERE groupId=?",
        )
        .run(id, Number(wait), id)
      this.db.exec(
        `DELETE FROM inbox WHERE state IN ('done','interrupted') AND seq <= (SELECT seq FROM inbox ORDER BY seq DESC LIMIT 1 OFFSET ${retained})`,
      )
    })
  }
  finish(id: string, interrupted = false) {
    this.db
      .prepare("UPDATE inbox SET state=? WHERE id=? AND state='waiting'")
      .run(interrupted ? 'interrupted' : 'done', id)
  }
}
