import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// The channel stops retrying inbox items after one day. Keep a longer replay window.
const RETENTION_MS = 7 * 24 * 60 * 60_000

type OperationState = { kind: 'started' } | { kind: 'completed'; text: string }

/** Records ownership of an execution before calling the native service. */
export class ScheduleOperations {
  private readonly db: DatabaseSync

  constructor(profileDir: string) {
    const dir = join(profileDir, 'dsh-schedule-weixin')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(join(dir, 'operations.sqlite'))
    try {
      this.db.exec(`PRAGMA busy_timeout=1000;
        CREATE TABLE IF NOT EXISTS operations (
          request_id TEXT PRIMARY KEY,
          created_at INTEGER NOT NULL,
          reply TEXT
        )`)
      this.db.prepare('DELETE FROM operations WHERE created_at < ?').run(Date.now() - RETENTION_MS)
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  read(requestId: string): OperationState | undefined {
    const row = this.db.prepare('SELECT reply FROM operations WHERE request_id = ?').get(requestId) as { reply: string | null } | undefined
    if (!row) return undefined
    return row.reply === null ? { kind: 'started' } : { kind: 'completed', text: row.reply }
  }

  start(requestId: string): boolean {
    const result = this.db.prepare('INSERT INTO operations (request_id, created_at) VALUES (?, ?) ON CONFLICT DO NOTHING')
      .run(requestId, Date.now())
    return result.changes === 1
  }

  complete(requestId: string, reply: string): void {
    this.db.prepare('UPDATE operations SET reply = ? WHERE request_id = ? AND reply IS NULL').run(reply, requestId)
  }

  close(): void {
    this.db.close()
  }
}
