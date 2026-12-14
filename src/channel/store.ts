import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import type {
  AccessSpec, ChannelPermission, DeliveryReceipt, DeliveryStatus, ReplyWaitReceipt, RouteTarget,
} from './contract.js'
import type { ConsumerSpec } from './contract.js'
import type { MessageHistoryBusiness, MessageHistoryDetails, MessageHistoryEntry, MessageHistoryGroup, MessageHistoryGroupsPage, MessageHistoryPage, MessageRecordInput } from './message-history.js'
import { createHash } from 'node:crypto'
import type { ChannelModeSettings, ChannelModeUpdate } from './access-view.js'

export type AccessRequestStatus = 'pending' | 'approved' | 'denied' | 'revoked'
export type ReplyWaitStatus = ReplyWaitReceipt['status']
export type ReceivePermission = Extract<ChannelPermission, 'inbound.explicit' | 'inbound.auto'>

export interface AccessRequestInput {
  requestId: string
  consumerId: string
  targetId?: string
  spec: AccessSpec
  createdAt?: number
}
export interface AccessRequestRecord extends AccessRequestInput {
  status: AccessRequestStatus
  decidedAt?: number
}
export interface AccessRequestQuery { consumerId?: string; bindingEpoch?: string; status?: AccessRequestStatus }
export interface ExclusiveAccess {
  request: AccessRequestRecord
  conversationId: string
  revision: string
}
export interface GrantInput {
  consumerId: string
  targetId?: string
  bindingEpoch: string
  permission: ChannelPermission
  grantedAt?: number
}
export interface InboundClaim { bindingEpoch: string; peerId: string; messageId: string; requestId: string; waitId?: string }
/** Durable inbound work. `interactionId` is the conversation alias used for FIFO ordering. */
export interface InboxRecord {
  inboxId: string
  bindingEpoch: string
  peerId: string
  targetId: string
  interactionId: string
  accessVersion?: string
  receivePermission?: ReceivePermission
  messageId: string
  requestId: string
  payload: unknown
  attempts: number
  availableAt: number
  leaseOwner?: string
  leaseUntil?: number
}
export interface OutboundInput {
  deliveryId: string
  bindingEpoch: string
  consumerId: string
  peerId: string
  idempotencyKey: string
  contentHash: string
  partCount: number
  createdAt?: number
}
export interface OutboundRecord extends OutboundInput { receipt: DeliveryReceipt }
export interface OutboundQuery { bindingEpoch?: string; consumerId?: string }
export type CreateOutboundResult = { kind: 'created' | 'existing' | 'conflict'; receipt: DeliveryReceipt }
export interface ReplyWaitInput {
  waitId: string
  interactionId: string
  bindingEpoch: string
  peerId: string
  targetId: string
  prompt: import('./contract.js').ReplyPrompt & { routing?: { accessVersion: string; permission: 'inbound.explicit' | 'inbound.auto' } }
  expiresAt: number
  createdAt?: number
}
export interface ReplyWaitRecord extends ReplyWaitInput { status: ReplyWaitStatus; answeredAt?: number }
export interface RouteInput {
  bindingEpoch: string; peerId: string; messageId: string; requestId?: string; targetId?: string;
  interactionId?: string; userText: string; decision: string; strategy: string; outcome: string; accessVersion?: string
}
export interface RouteRecord {
  messageId: string; requestId?: string; targetId?: string; interactionId?: string;
  userText: string; replyText?: string; hasFile: boolean; decision: string; strategy: string;
  outcome: string; createdAt: number; accessVersion?: string
}

const now = () => Date.now()
const json = (value: unknown) => JSON.stringify(value)
const scopedMessageId = (bindingEpoch: string, peerId: string, direction: string, id: string) =>
  `m_${createHash('sha256').update(`${bindingEpoch}\0${peerId}\0${direction}\0${id}`).digest('hex').slice(0, 32)}`
const BUSINESS_HISTORY_SQL = `WITH history AS (
  SELECT m.*, d.status AS delivery_status,
    COALESCE(m.business_id,d.consumer_id,json_extract(m.route_json,'$.businessId')) AS sender_identity
  FROM message_ledger m LEFT JOIN outbound_deliveries d
    ON m.direction='outbound' AND d.delivery_id=m.original_id AND d.binding_epoch=m.binding_epoch AND d.peer_id=m.peer_id
  WHERE m.binding_epoch=?
), identified_history AS (
  SELECT history.*,
    CASE WHEN substr(sender_identity,1,6)='reply:' THEN substr(sender_identity,7) ELSE sender_identity END AS consumer_identity
  FROM history
), business_history AS (
  SELECT identified_history.*,
    CASE
      WHEN consumer_identity IN ('dsh-weixin','dsh-weixin/inbound','dsh-weixin/web','dsh-weixin/push') THEN 'builtin:clawbot'
      WHEN consumer_identity IS NULL THEN 'system:unattributed'
      ELSE 'plugin:' || consumer_identity
    END AS history_business
  FROM identified_history
)`

// A reply can inherit its interaction only from the exact inbound request for this consumer and peer.
const GROUPED_HISTORY_SQL = `${BUSINESS_HISTORY_SQL}, conversation_history AS (
  SELECT h.*, COALESCE(json_extract(h.route_json,'$.conversationId'),
    CASE WHEN h.direction='outbound' AND h.request_id IS NOT NULL THEN (
      SELECT json_extract(i.route_json,'$.conversationId') FROM message_ledger i
      WHERE i.binding_epoch=h.binding_epoch AND i.peer_id=h.peer_id AND i.request_id=h.request_id AND i.direction='inbound'
        AND COALESCE(i.business_id,json_extract(i.route_json,'$.businessId'))=h.consumer_identity
        AND json_extract(i.route_json,'$.conversationId') IS NOT NULL
      ORDER BY i.created_at DESC,i.public_id DESC LIMIT 1
    ) END) AS history_conversation
  FROM business_history h WHERE h.history_business=?
), grouped_history AS (
  SELECT conversation_history.*,
    CASE
      WHEN history_conversation IS NOT NULL THEN 'conversation'
      WHEN direction='outbound' AND (consumer_identity IN ('dsh-weixin/web','dsh-weixin/push')
        OR (request_id IS NULL AND substr(history_business,1,7)='plugin:')) THEN 'push'
      ELSE 'unthreaded'
    END AS history_kind
  FROM conversation_history
), keyed_history AS (
  SELECT grouped_history.*,
    CASE WHEN history_kind='conversation' THEN history_conversation_key(binding_epoch,history_business,peer_id,history_conversation)
      ELSE history_kind END AS history_group
  FROM grouped_history
)`
const foldHistoryText = (value: string) => value.normalize('NFKC').toLowerCase()
const HISTORY_TEXT_MATCH = `instr(history_fold(text),?)>0 OR instr(history_fold(source),?)>0
  OR instr(history_fold(json_extract(route_json,'$.title')),?)>0
  OR EXISTS (SELECT 1 FROM json_each(attachments_json) WHERE instr(history_fold(value),?)>0)`
const safeRouteText = (value: string | undefined, max: number) => value?.slice(0, max)
  .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [redacted]')
  .replace(/\b(api[_-]?key|access[_-]?token|secret|password|credential)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
const MAX_INBOX_AGE_MS = 24 * 60 * 60_000
const MAX_INBOX_ATTEMPTS = 6
const MAX_ACTIVE_INBOX_ITEMS = 100
const safeMessageText = (value: string | undefined, max: number) => value?.slice(0, max)
  .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [redacted]')
  .replace(/\b(api[_-]?key|access[_-]?token|secret|password|credential)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
  .replace(/\b(approval|approve|permission)[-_ ]?(?:id|token)\s*[:=]?\s*[A-Za-z0-9._:-]+/gi, '$1=[redacted]')
  .replace(/(\/(?:approve|deny|answer)\s+)[0-9a-f]{16}/gi, '$1[redacted]')

/**
 * Durable channel metadata store. The SQLite module is loaded only by `open`,
 * so importing the channel contract remains safe on older Node 22 runtimes.
 */
export class SqliteChannelStore {
  private constructor(private readonly db: DatabaseSync) {}

  static async open(path: string): Promise<SqliteChannelStore> {
    const { DatabaseSync } = await import('node:sqlite')
    const store = new SqliteChannelStore(new DatabaseSync(path))
    store.db.function('history_conversation_key', { deterministic: true, directOnly: true }, (epoch, business, peer, conversation) =>
      `g_${createHash('sha256').update(json([epoch, business, peer, conversation])).digest('hex').slice(0, 32)}`)
    store.db.function('history_fold', { deterministic: true, directOnly: true },
      value => typeof value === 'string' ? foldHistoryText(value) : '')
    try {
      store.migrate()
      return store
    } catch (error) {
      store.close()
      throw error
    }
  }

  database(): DatabaseSync { return this.db }

  close(): void { this.db.close() }

  private migrate(): void {
    const version = this.db.prepare('PRAGMA user_version').get() as { user_version: number }
    if (version.user_version > 7) throw new Error(`Unsupported channel database version ${version.user_version}`)
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS consumers (
        consumer_id TEXT PRIMARY KEY, spec_json TEXT NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS targets (
        target_id TEXT PRIMARY KEY, consumer_id TEXT, target_json TEXT NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS targets_consumer ON targets(consumer_id);
      CREATE TABLE IF NOT EXISTS inbox_capabilities (
        target_id TEXT PRIMARY KEY, access_version TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS access_requests (
        request_id TEXT PRIMARY KEY, consumer_id TEXT NOT NULL, target_id TEXT, binding_epoch TEXT NOT NULL,
        spec_json TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, decided_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS exclusive_access (
        binding_epoch TEXT PRIMARY KEY, request_id TEXT NOT NULL REFERENCES access_requests(request_id),
        conversation_id TEXT NOT NULL, revision TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS channel_modes (
        binding_epoch TEXT PRIMARY KEY, revision INTEGER NOT NULL, mode_revision INTEGER NOT NULL,
        inbound_plugins TEXT NOT NULL, push_restricted INTEGER NOT NULL, push_plugins TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS grants (
        grant_id INTEGER PRIMARY KEY, consumer_id TEXT NOT NULL, target_id TEXT NOT NULL DEFAULT '', binding_epoch TEXT NOT NULL,
        permission TEXT NOT NULL, granted_at INTEGER NOT NULL, request_id TEXT NOT NULL DEFAULT '',
        UNIQUE (consumer_id, target_id, binding_epoch, permission, request_id)
      );
      CREATE TABLE IF NOT EXISTS inbound_receipts (
        binding_epoch TEXT NOT NULL, peer_id TEXT NOT NULL, message_id TEXT NOT NULL,
        request_id TEXT NOT NULL, received_at INTEGER NOT NULL,
        PRIMARY KEY (binding_epoch, peer_id, message_id)
      );
      CREATE TABLE IF NOT EXISTS outbound_deliveries (
        delivery_id TEXT PRIMARY KEY, binding_epoch TEXT NOT NULL, consumer_id TEXT NOT NULL,
        peer_id TEXT NOT NULL, idempotency_key TEXT NOT NULL, content_hash TEXT NOT NULL,
        part_count INTEGER NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL,
        UNIQUE (binding_epoch, consumer_id, idempotency_key)
      );
      CREATE TABLE IF NOT EXISTS delivery_parts (
        delivery_id TEXT NOT NULL REFERENCES outbound_deliveries(delivery_id) ON DELETE CASCADE,
        part_index INTEGER NOT NULL, status TEXT NOT NULL,
        PRIMARY KEY (delivery_id, part_index)
      );
      CREATE TABLE IF NOT EXISTS interactions (
        interaction_id TEXT PRIMARY KEY, binding_epoch TEXT NOT NULL, peer_id TEXT NOT NULL,
        target_id TEXT NOT NULL, destination_ref TEXT NOT NULL, state_ref TEXT, title TEXT,
        status TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS reply_waits (
        wait_id TEXT PRIMARY KEY, interaction_id TEXT NOT NULL REFERENCES interactions(interaction_id),
        binding_epoch TEXT NOT NULL, peer_id TEXT NOT NULL, target_id TEXT NOT NULL,
        prompt TEXT NOT NULL, expires_at INTEGER NOT NULL, status TEXT NOT NULL,
        created_at INTEGER NOT NULL, answered_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS reply_waits_open ON reply_waits(binding_epoch, peer_id, status, expires_at);
      CREATE TABLE IF NOT EXISTS inbound_inbox (
        inbox_id TEXT PRIMARY KEY, binding_epoch TEXT NOT NULL, peer_id TEXT NOT NULL,
        target_id TEXT NOT NULL, interaction_id TEXT NOT NULL, message_id TEXT NOT NULL, request_id TEXT NOT NULL,
        access_version TEXT, receive_permission TEXT,
        payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
        available_at INTEGER NOT NULL, lease_owner TEXT, lease_until INTEGER, created_at INTEGER NOT NULL,
        UNIQUE(binding_epoch, peer_id, message_id)
      );
      CREATE INDEX IF NOT EXISTS inbound_inbox_conversation ON inbound_inbox(binding_epoch, peer_id, interaction_id, created_at, inbox_id);
      CREATE INDEX IF NOT EXISTS inbound_inbox_ready ON inbound_inbox(status, available_at, lease_until);
      CREATE TABLE IF NOT EXISTS route_records (
        binding_epoch TEXT NOT NULL, peer_id TEXT NOT NULL, message_id TEXT NOT NULL,
        request_id TEXT, target_id TEXT, interaction_id TEXT, user_text TEXT NOT NULL,
        reply_text TEXT, has_file INTEGER NOT NULL DEFAULT 0, decision TEXT NOT NULL,
        strategy TEXT NOT NULL, outcome TEXT NOT NULL, created_at INTEGER NOT NULL, access_version TEXT, reply_sequence INTEGER NOT NULL DEFAULT -1,
        PRIMARY KEY(binding_epoch, peer_id, message_id)
      );
      CREATE INDEX IF NOT EXISTS route_records_request ON route_records(binding_epoch, peer_id, request_id);
      CREATE INDEX IF NOT EXISTS route_records_age ON route_records(created_at);
      CREATE TABLE IF NOT EXISTS routing_clarifications (
        binding_epoch TEXT NOT NULL, peer_id TEXT NOT NULL, payload_json TEXT NOT NULL, expires_at INTEGER NOT NULL,
        PRIMARY KEY(binding_epoch,peer_id)
      );
      CREATE TABLE IF NOT EXISTS message_ledger (
        ledger_id TEXT PRIMARY KEY, original_id TEXT NOT NULL, public_id TEXT NOT NULL, binding_epoch TEXT NOT NULL, peer_id TEXT NOT NULL,
        direction TEXT NOT NULL, source TEXT NOT NULL, status TEXT NOT NULL, text TEXT, attachments_json TEXT NOT NULL,
        request_id TEXT, created_at INTEGER NOT NULL, route_json TEXT, business_id TEXT,
        UNIQUE(binding_epoch,peer_id,direction,public_id)
      );
      CREATE INDEX IF NOT EXISTS message_ledger_page ON message_ledger(binding_epoch,created_at DESC,public_id DESC);
      CREATE INDEX IF NOT EXISTS message_ledger_request ON message_ledger(binding_epoch,peer_id,request_id);
      CREATE INDEX IF NOT EXISTS message_ledger_detail ON message_ledger(binding_epoch,public_id);
    `)
    const routeColumns = this.db.prepare('PRAGMA table_info(route_records)').all() as Array<{ name: string }>
    if (!routeColumns.some(column => column.name === 'access_version')) this.db.exec('ALTER TABLE route_records ADD COLUMN access_version TEXT')
    if (!routeColumns.some(column => column.name === 'reply_sequence')) {
      this.db.exec('ALTER TABLE route_records ADD COLUMN reply_sequence INTEGER NOT NULL DEFAULT -1')
    }
    this.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(message_ledger)').all() as Array<{ name: string }>
      if (!columns.some(column => column.name === 'original_id')) {
        this.db.exec("ALTER TABLE message_ledger ADD COLUMN original_id TEXT NOT NULL DEFAULT ''")
      }
      const needsBusinessBackfill = !columns.some(column => column.name === 'business_id')
      if (needsBusinessBackfill) this.db.exec('ALTER TABLE message_ledger ADD COLUMN business_id TEXT')
      if (version.user_version < 4) {
        this.backfillMessageLedger()
        this.db.exec('PRAGMA user_version = 4')
      }
      if (needsBusinessBackfill) this.backfillBusinessSnapshots()
      if (version.user_version < 5) {
        const bindings = this.db.prepare("SELECT DISTINCT binding_epoch FROM access_requests WHERE status='approved'").all() as { binding_epoch: string }[]
        for (const binding of bindings) this.retireBusinessAccess(binding.binding_epoch)
      }
      if (version.user_version < 6) {
        const accessColumns = this.db.prepare('PRAGMA table_info(exclusive_access)').all() as { name: string }[]
        if (!accessColumns.some(column => column.name === 'revision')) {
          this.db.exec("ALTER TABLE exclusive_access ADD COLUMN revision TEXT NOT NULL DEFAULT ''")
          this.db.exec("UPDATE exclusive_access SET revision=lower(hex(randomblob(16))) WHERE revision='' ")
        }
      }
      if (version.user_version < 7) {
        this.db.exec(`UPDATE inbound_inbox SET status='revoked',payload_json='null',lease_owner=NULL,lease_until=NULL
          WHERE receive_permission IS NOT NULL AND status IN ('pending','leased') AND NOT EXISTS (
            SELECT 1 FROM exclusive_access e WHERE e.binding_epoch=inbound_inbox.binding_epoch
              AND e.conversation_id=inbound_inbox.interaction_id
          )`)
        this.db.exec('PRAGMA user_version = 7')
      }
    })
    this.pruneRoutes()
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const value = work()
      this.db.exec('COMMIT')
      return value
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** Persist only bounded conversational metadata; media bytes and paths are never accepted here. */
  putRoute(input: RouteInput): void {
    const clip = (value: string | undefined, max: number) => value?.slice(0, max)
    this.db.prepare(`INSERT OR IGNORE INTO route_records
      (binding_epoch,peer_id,message_id,request_id,target_id,interaction_id,user_text,decision,strategy,outcome,created_at,access_version)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(input.bindingEpoch, input.peerId, input.messageId,
      clip(input.requestId, 200) ?? null, clip(input.targetId, 200) ?? null, clip(input.interactionId, 200) ?? null,
      safeRouteText(input.userText, 4000) ?? '', clip(input.decision, 160) ?? '', clip(input.strategy, 160) ?? '',
      clip(input.outcome, 160) ?? '', now(), clip(input.accessVersion, 200) ?? null)
    this.pruneRoutes()
    this.snapshotMessageRoute(input.bindingEpoch, input.peerId, input.messageId)
  }

  hasSelectedClawbot(input: { bindingEpoch: string; peerId: string; messageId: string }): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM route_records WHERE binding_epoch=? AND peer_id=? AND message_id=?
      AND decision='default' AND outcome='selected'`).get(input.bindingEpoch, input.peerId, input.messageId))
  }

  clearRoutingHistory(bindingEpoch: string, peerId: string): void {
    this.transaction(() => {
      this.db.prepare('DELETE FROM route_records WHERE binding_epoch=? AND peer_id=?').run(bindingEpoch, peerId)
      this.clearRoutingClarification(bindingEpoch, peerId)
    })
  }

  listRoutes(bindingEpoch: string, peerId: string, limit = 20): RouteRecord[] {
    this.pruneRoutes()
    const count = Math.max(1, Math.min(100, Math.trunc(limit)))
    const rows = this.db.prepare(`SELECT * FROM route_records WHERE binding_epoch=? AND peer_id=?
      ORDER BY created_at DESC,rowid DESC LIMIT ?`).all(bindingEpoch, peerId, count).reverse() as any[]
    return rows.map(row => ({ messageId: row.message_id, ...(row.request_id == null ? {} : { requestId: row.request_id }),
      ...(row.target_id == null ? {} : { targetId: row.target_id }), ...(row.interaction_id == null ? {} : { interactionId: row.interaction_id }),
      userText: row.user_text, ...(row.reply_text == null ? {} : { replyText: row.reply_text }), hasFile: !!row.has_file,
      decision: row.decision, strategy: row.strategy, outcome: row.outcome, createdAt: row.created_at,
      ...(row.access_version == null ? {} : { accessVersion: row.access_version }) }))
  }

  noteRouteReply(bindingEpoch: string, peerId: string, requestId: string, text: string | undefined,
    hasFile: boolean, deliveryId?: string): void {
    const delivery = deliveryId ? this.db.prepare(`SELECT rowid AS sequence FROM outbound_deliveries
      WHERE delivery_id=? AND binding_epoch=? AND peer_id=? AND status='accepted'`)
      .get(deliveryId, bindingEpoch, peerId) as { sequence: number } | undefined : undefined
    const sequence = delivery?.sequence ?? 0
    if (deliveryId && !delivery) return
    const preview = safeRouteText(text, 4000) || null
    this.db.prepare(`UPDATE route_records SET
      reply_text=CASE WHEN ? IS NOT NULL AND reply_sequence<? THEN ? ELSE reply_text END,
      reply_sequence=CASE WHEN ? IS NOT NULL THEN MAX(reply_sequence,?) ELSE reply_sequence END,
      has_file=MAX(has_file,?) WHERE rowid=(SELECT rowid FROM route_records WHERE binding_epoch=? AND peer_id=?
        AND request_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1)`)
      .run(preview, sequence, preview, preview, sequence, hasFile ? 1 : 0, bindingEpoch, peerId, requestId)
  }

  linkClawbotRoute(bindingEpoch: string, peerId: string, messageId: string, requestId: string,
    interactionId: string, outcome: 'queued' | 'rejected'): void {
    this.db.prepare(`UPDATE route_records SET request_id=?,interaction_id=?,outcome=?
      WHERE binding_epoch=? AND peer_id=? AND message_id=? AND decision='default'`)
      .run(requestId.slice(0, 200), interactionId.slice(0, 200), outcome, bindingEpoch, peerId, messageId)
    this.snapshotMessageRoute(bindingEpoch, peerId, messageId)
  }

  /** Record bounded text/attachment labels. Raw peer IDs remain private to SQLite. */
  recordMessage(input: MessageRecordInput): void {
    if (!input.bindingEpoch || !input.peerId || !input.id) return
    const rawId = input.id.slice(0, 500)
    const publicId = scopedMessageId(input.bindingEpoch, input.peerId, input.direction, rawId)
    const ledgerId = `msg_${createHash('sha256').update(`${input.bindingEpoch}\0${input.peerId}\0${input.direction}\0${rawId}`).digest('hex')}`
    const at = Number.isFinite(input.createdAt) ? Math.trunc(input.createdAt!) : now()
    const attachments = (input.attachments ?? []).slice(0, 20).map(item => safeMessageText(item, 300) ?? '')
    const route = input.direction === 'inbound' ? this.routeSnapshot(input.bindingEpoch, input.peerId, rawId) : undefined
    const businessId = input.businessId ?? route?.businessId
    this.db.prepare(`INSERT INTO message_ledger(ledger_id,original_id,public_id,binding_epoch,peer_id,direction,source,status,text,attachments_json,request_id,created_at,route_json,business_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(binding_epoch,peer_id,direction,public_id) DO UPDATE SET
      status=excluded.status, text=COALESCE(message_ledger.text,excluded.text), attachments_json=CASE WHEN message_ledger.attachments_json='[]' THEN excluded.attachments_json ELSE message_ledger.attachments_json END,
      request_id=COALESCE(message_ledger.request_id,excluded.request_id), route_json=COALESCE(message_ledger.route_json,excluded.route_json), business_id=COALESCE(message_ledger.business_id,excluded.business_id)`)
      .run(ledgerId, rawId, publicId, input.bindingEpoch, input.peerId, input.direction, safeMessageText(input.source, 80) ?? 'unknown',
        safeMessageText(input.status, 80) ?? 'unknown', safeMessageText(input.text, 6000) ?? null, json(attachments),
        safeMessageText(input.requestId, 200) ?? null, at, route ? json(route) : null, businessId ?? null)
  }

  updateMessageStatus(bindingEpoch: string, id: string, status: string): void {
    this.db.prepare("UPDATE message_ledger SET status=? WHERE binding_epoch=? AND original_id=? AND direction='outbound'")
      .run(safeMessageText(status, 80) ?? 'unknown', bindingEpoch, id)
  }

  listMessages(bindingEpoch: string, filter: { direction?: 'inbound' | 'outbound'; before?: string; limit?: number } = {}): MessageHistoryPage {
    const limit = Math.max(1, Math.min(100, Math.trunc(filter.limit ?? 50)))
    const where = ['m.binding_epoch=?'], args: SQLInputValue[] = [bindingEpoch]
    if (filter.direction) { where.push('m.direction=?'); args.push(filter.direction) }
    if (filter.before) {
      const cursor = this.decodeMessageCursor(filter.before)
      if (cursor) { where.push('(m.created_at<? OR (m.created_at=? AND m.public_id<?))'); args.push(cursor.at, cursor.at, cursor.id) }
    }
    const rows = this.db.prepare(`SELECT m.*, d.status AS delivery_status,d.consumer_id AS delivery_consumer_id,json_extract(c.spec_json,'$.title') AS consumer_title FROM message_ledger m
      LEFT JOIN outbound_deliveries d ON m.direction='outbound' AND d.delivery_id=m.original_id AND d.binding_epoch=m.binding_epoch AND d.peer_id=m.peer_id
      LEFT JOIN consumers c ON c.consumer_id=CASE WHEN d.consumer_id LIKE 'reply:%' THEN substr(d.consumer_id,7) ELSE d.consumer_id END
      WHERE ${where.join(' AND ')} ORDER BY m.created_at DESC,m.public_id DESC LIMIT ?`).all(...args, limit + 1) as any[]
    const more = rows.length > limit
    const items = rows.slice(0, limit).map(row => this.messageEntry(row))
    return { items, ...(more && items.length ? { nextCursor: this.encodeMessageCursor(rows[limit - 1].created_at, rows[limit - 1].public_id) } : {}) }
  }

  messageDetails(bindingEpoch: string, id: string): MessageHistoryDetails | undefined {
    const row = this.db.prepare(`${BUSINESS_HISTORY_SQL}
      SELECT h.*,json_extract(c.spec_json,'$.title') AS consumer_title
      FROM business_history h LEFT JOIN consumers c ON c.consumer_id=h.consumer_identity
      WHERE h.public_id=? LIMIT 1`).get(bindingEpoch, id) as any
    if (!row) return undefined
    const message = this.messageEntry(row)
    const requestId = message.requestId ?? message.route?.requestId
    if (!requestId) return { message, related: [] }
    const relatedRows = this.db.prepare(`${BUSINESS_HISTORY_SQL}
      SELECT h.*,json_extract(c.spec_json,'$.title') AS consumer_title
      FROM business_history h LEFT JOIN consumers c ON c.consumer_id=h.consumer_identity
      WHERE h.peer_id=? AND h.history_business=? AND h.public_id!=?
        AND (h.request_id=? OR json_extract(h.route_json,'$.requestId')=?)
      ORDER BY h.created_at DESC,h.public_id DESC LIMIT 100`)
      .all(bindingEpoch, row.peer_id, row.history_business, row.public_id, requestId, requestId) as any[]
    return { message, related: relatedRows.map(item => this.messageEntry(item)) }
  }

  listMessageBusinesses(bindingEpoch: string): { items: MessageHistoryBusiness[] } {
    const items = this.db.prepare(`${BUSINESS_HISTORY_SQL}
      SELECT h.history_business AS id,
        CASE h.history_business
          WHEN 'builtin:clawbot' THEN '微信 ClawBot'
          WHEN 'system:unattributed' THEN '归属未知'
          ELSE COALESCE(MAX(json_extract(c.spec_json,'$.title')),
            MAX(CASE WHEN h.direction='outbound' AND h.source<>'legacy' THEN h.source END),
            MAX(json_extract(h.route_json,'$.capability')),h.consumer_identity)
        END AS name
      FROM business_history h LEFT JOIN consumers c ON c.consumer_id=h.consumer_identity
      GROUP BY h.history_business
      ORDER BY CASE h.history_business WHEN 'builtin:clawbot' THEN 0 WHEN 'system:unattributed' THEN 2 ELSE 1 END,name,id`)
      .all(bindingEpoch) as unknown as MessageHistoryBusiness[]
    return { items }
  }

  listMessageGroups(bindingEpoch: string, filter: {
    businessId: string; search?: string; before?: string; limit?: number
  }): MessageHistoryGroupsPage {
    const limit = Math.max(1, Math.min(100, Math.trunc(filter.limit ?? 40)))
    const cursor = filter.before ? this.decodeMessageCursor(filter.before) : undefined
    const search = filter.search?.trim() ? foldHistoryText(filter.search.trim()) : undefined
    const searchMatch = search
      ? `MAX(CASE WHEN ${HISTORY_TEXT_MATCH} THEN 1 ELSE 0 END) OVER (PARTITION BY history_group)` : '1'
    const rows = this.db.prepare(`${GROUPED_HISTORY_SQL}, ranked_history AS (
      SELECT history_group AS id,history_kind AS kind,created_at AS at,
        substr(COALESCE(NULLIF(text,''),json_extract(attachments_json,'$[0]')),1,180) AS preview,
        FIRST_VALUE(COALESCE(NULLIF(json_extract(route_json,'$.title'),''),
          CASE WHEN direction='inbound' THEN NULLIF(text,'') END)) OVER (
          PARTITION BY history_group ORDER BY
            CASE WHEN NULLIF(json_extract(route_json,'$.title'),'') IS NOT NULL THEN 0
              WHEN direction='inbound' AND NULLIF(text,'') IS NOT NULL THEN 1 ELSE 2 END,
            created_at,public_id
        ) AS title,
        ROW_NUMBER() OVER (PARTITION BY history_group ORDER BY created_at DESC,public_id DESC) AS rank,
        ${searchMatch} AS matches
      FROM keyed_history
    )
    SELECT id,kind,at,preview,COALESCE(substr(title,1,120),'') AS title FROM ranked_history
    WHERE rank=1 AND matches=1 ${cursor ? 'AND (at,id)<(?,?)' : ''}
    ORDER BY at DESC,id DESC LIMIT ?`)
      .all(bindingEpoch, filter.businessId, ...(search ? [search, search, search, search] : []),
        ...(cursor ? [cursor.at, cursor.id] : []), limit + 1) as unknown as Array<Omit<MessageHistoryGroup, 'preview'> & { preview: string | null }>
    const items = rows.slice(0, limit).map(({ preview, ...group }) => ({ ...group, ...(preview ? { preview } : {}) }))
    const last = items.at(-1)
    return { items, ...(rows.length > limit && last ? { nextCursor: this.encodeMessageCursor(last.at, last.id) } : {}) }
  }

  listGroupMessages(bindingEpoch: string, filter: {
    businessId: string; groupId: string; search?: string; before?: string; limit?: number
  }): MessageHistoryPage {
    const limit = Math.max(1, Math.min(100, Math.trunc(filter.limit ?? 50)))
    const cursor = filter.before ? this.decodeMessageCursor(filter.before) : undefined
    const search = filter.search?.trim() ? foldHistoryText(filter.search.trim()) : undefined
    const rows = this.db.prepare(`${GROUPED_HISTORY_SQL}
      SELECT h.*,json_extract(c.spec_json,'$.title') AS consumer_title
      FROM keyed_history h LEFT JOIN consumers c ON c.consumer_id=h.consumer_identity
      WHERE h.history_group=? ${search ? `AND (${HISTORY_TEXT_MATCH})` : ''}
        ${cursor ? 'AND (h.created_at,h.public_id)<(?,?)' : ''}
      ORDER BY h.created_at DESC,h.public_id DESC LIMIT ?`)
      .all(bindingEpoch, filter.businessId, filter.groupId, ...(search ? [search, search, search, search] : []),
        ...(cursor ? [cursor.at, cursor.id] : []), limit + 1) as any[]
    const items = rows.slice(0, limit).map(row => this.messageEntry(row))
    const last = items.at(-1)
    return { items, ...(rows.length > limit && last ? { nextCursor: this.encodeMessageCursor(last.at, last.id) } : {}) }
  }

  private messageEntry(row: any): MessageHistoryEntry {
    const route = row.route_json ? JSON.parse(row.route_json) : undefined
    const source = row.source === 'legacy' && row.direction === 'outbound' && row.consumer_title ? row.consumer_title : row.source
    return { id: row.public_id, direction: row.direction, source, peer: `peer-${createHash('sha256').update(`${row.binding_epoch}\0${row.peer_id}`).digest('hex').slice(0, 8)}`, status: row.delivery_status ?? row.status,
      ...(row.text == null ? {} : { text: row.text }), attachments: JSON.parse(row.attachments_json), at: row.created_at,
      ...(row.request_id == null ? {} : { requestId: row.request_id }), ...(route ? { route } : {}) }
  }
  private routeSnapshot(bindingEpoch: string, peerId: string, messageId: string): MessageHistoryEntry['route'] | undefined {
    const row = this.db.prepare(`SELECT r.decision,r.strategy,r.outcome,r.interaction_id,r.request_id,r.target_id,
      json_extract(t.target_json,'$.title') AS target_title,t.consumer_id AS target_consumer_id,i.title AS interaction_title
      FROM route_records r LEFT JOIN targets t ON t.target_id=r.target_id
      LEFT JOIN interactions i ON i.interaction_id=r.interaction_id AND i.binding_epoch=r.binding_epoch AND i.peer_id=r.peer_id
      WHERE r.binding_epoch=? AND r.peer_id=? AND r.message_id=?`).get(bindingEpoch, peerId, messageId) as any
    if (!row) return undefined
    const capability = row.target_title ?? (row.decision === 'default' ? 'ClawBot' : undefined)
    const businessId = row.decision === 'default' ? 'dsh-weixin' : row.target_consumer_id
      ?? (row.target_id == null && row.request_id ? 'dsh-weixin/inbound' : undefined)
    return { decision: row.decision, strategy: row.strategy, outcome: row.outcome,
      ...(capability ? { capability } : {}), ...(businessId ? { businessId } : {}),
      ...(row.interaction_id == null ? {} : { conversationId: row.interaction_id }), ...(row.interaction_title == null ? {} : { title: row.interaction_title }), ...(row.request_id == null ? {} : { requestId: row.request_id }) }
  }
  private snapshotMessageRoute(bindingEpoch: string, peerId: string, messageId: string): void {
    const route = this.routeSnapshot(bindingEpoch, peerId, messageId)
    if (!route) return
    const publicId = scopedMessageId(bindingEpoch, peerId, 'inbound', messageId)
    this.db.prepare(`UPDATE message_ledger SET route_json=?,request_id=?,business_id=COALESCE(business_id,?) WHERE binding_epoch=? AND peer_id=? AND direction='inbound' AND public_id=?`)
      .run(json(route), route.requestId ?? null, route.businessId ?? null, bindingEpoch, peerId, publicId)
  }
  private backfillBusinessSnapshots(): void {
    // Persist provenance before route records are pruned; old delivery records remain authoritative.
    const routes = this.db.prepare(`SELECT binding_epoch,peer_id,message_id FROM route_records`).all() as Array<{binding_epoch:string;peer_id:string;message_id:string}>
    const update = this.db.prepare(`UPDATE message_ledger SET
      route_json=json_patch(?,COALESCE(route_json,'{}')),request_id=COALESCE(request_id,?),business_id=COALESCE(business_id,?)
      WHERE binding_epoch=? AND peer_id=? AND direction='inbound' AND public_id=?`)
    for (const { binding_epoch: epoch, peer_id: peer, message_id: message } of routes) {
      const route = this.routeSnapshot(epoch, peer, message)
      if (!route) continue
      update.run(json(route), route.requestId ?? null, route.businessId ?? null,
        epoch, peer, scopedMessageId(epoch, peer, 'inbound', message))
    }
    this.db.prepare(`UPDATE message_ledger SET business_id=(SELECT d.consumer_id FROM outbound_deliveries d
      WHERE d.delivery_id=message_ledger.original_id AND d.binding_epoch=message_ledger.binding_epoch AND d.peer_id=message_ledger.peer_id)
      WHERE direction='outbound' AND business_id IS NULL AND EXISTS (SELECT 1 FROM outbound_deliveries d
      WHERE d.delivery_id=message_ledger.original_id AND d.binding_epoch=message_ledger.binding_epoch AND d.peer_id=message_ledger.peer_id)`).run()
  }
  private encodeMessageCursor(at: number, id: string): string { return Buffer.from(json({ at, id })).toString('base64url') }
  private decodeMessageCursor(value: string): { at: number; id: string } | undefined {
    try { const v = JSON.parse(Buffer.from(value, 'base64url').toString()) as any; return Number.isFinite(v.at) && typeof v.id === 'string' ? v : undefined } catch { return undefined }
  }
  private backfillMessageLedger(): void {
    // Keep all captured history. Legacy route previews and receipts contain no bodies; never invent text.
    const insert = this.db.prepare(`INSERT OR IGNORE INTO message_ledger
      (ledger_id,original_id,public_id,binding_epoch,peer_id,direction,source,status,text,attachments_json,request_id,created_at,route_json,business_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    const routes = this.db.prepare(`SELECT r.*,json_extract(t.target_json,'$.title') AS target_title,t.consumer_id AS target_consumer_id FROM route_records r
      LEFT JOIN targets t ON t.target_id=r.target_id`).all() as any[]
    for (const row of routes) {
      const publicId = scopedMessageId(row.binding_epoch, row.peer_id, 'inbound', row.message_id)
      const route = { decision: row.decision, strategy: row.strategy, outcome: row.outcome,
        capability: row.target_title ?? (row.decision === 'default' ? 'ClawBot' : undefined),
        ...(row.decision === 'default' ? { businessId: 'dsh-weixin' } : row.target_consumer_id ? { businessId: row.target_consumer_id } : {}),
        ...(row.interaction_id == null ? {} : { conversationId: row.interaction_id }), ...(row.interaction_title == null ? {} : { title: row.interaction_title }), ...(row.request_id == null ? {} : { requestId: row.request_id }) }
      insert.run(`legacy_${publicId}`, row.message_id, publicId, row.binding_epoch, row.peer_id, 'inbound', 'legacy',
        ['queued', 'selected', 'rejected'].includes(row.outcome) ? row.outcome : 'received',
        safeMessageText(row.user_text, 6000) ?? null, '[]', row.request_id, row.created_at, json(route), row.decision === 'default' ? 'dsh-weixin' : row.target_consumer_id ?? null)
    }
    const inbox = this.db.prepare(`SELECT i.*,json_extract(t.target_json,'$.title') AS target_title,t.consumer_id AS target_consumer_id FROM inbound_inbox i
      LEFT JOIN targets t ON t.target_id=i.target_id WHERE NOT EXISTS
      (SELECT 1 FROM route_records r WHERE r.binding_epoch=i.binding_epoch AND r.peer_id=i.peer_id AND r.message_id=i.message_id)`).all() as any[]
    for (const row of inbox) {
      const publicId = scopedMessageId(row.binding_epoch, row.peer_id, 'inbound', row.message_id)
      const route = { decision: 'delivered', strategy: 'legacy', outcome: row.status,
        ...(row.target_title == null ? {} : { capability: row.target_title }),
        ...(row.target_consumer_id == null ? {} : { businessId: row.target_consumer_id }),
        ...(row.interaction_id == null ? {} : { conversationId: row.interaction_id }), requestId: row.request_id }
      insert.run(`legacy_${publicId}`, row.message_id, publicId, row.binding_epoch, row.peer_id, 'inbound', 'legacy',
        row.status, null, '[]', row.request_id, row.created_at, json(route), row.target_consumer_id ?? null)
    }
    const deliveries = this.db.prepare(`SELECT d.*,json_extract(c.spec_json,'$.title') AS consumer_title FROM outbound_deliveries d
      LEFT JOIN consumers c ON c.consumer_id=CASE WHEN d.consumer_id LIKE 'reply:%' THEN substr(d.consumer_id,7) ELSE d.consumer_id END`).all() as any[]
    for (const row of deliveries) {
      const publicId = scopedMessageId(row.binding_epoch, row.peer_id, 'outbound', row.delivery_id)
      const source = safeMessageText(row.consumer_title, 80)
        ?? (row.consumer_id === 'dsh-weixin/web' ? 'DSH Web 推送'
          : row.consumer_id === 'dsh-weixin/inbound' ? '微信通道' : 'legacy')
      insert.run(`legacy_${publicId}`, row.delivery_id, publicId, row.binding_epoch, row.peer_id, 'outbound', source,
        row.status, null, '[]', null, row.created_at, null, row.consumer_id)
    }
  }

  private pruneRoutes(): void {
    this.db.prepare('DELETE FROM route_records WHERE created_at < ?').run(now() - 30 * 24 * 60 * 60_000)
    this.db.prepare(`DELETE FROM route_records WHERE rowid IN (SELECT rowid FROM route_records ORDER BY created_at DESC,rowid DESC LIMIT -1 OFFSET 2000)`).run()
    this.db.prepare('DELETE FROM routing_clarifications WHERE expires_at<=?').run(now())
  }

  readRoutingClarification(bindingEpoch: string, peerId: string): unknown {
    const row = this.db.prepare(`SELECT payload_json FROM routing_clarifications WHERE binding_epoch=? AND peer_id=? AND expires_at>?`)
      .get(bindingEpoch, peerId, now()) as { payload_json: string } | undefined
    if (!row) {
      this.clearRoutingClarification(bindingEpoch, peerId)
      return undefined
    }
    return JSON.parse(row.payload_json) as unknown
  }

  writeRoutingClarification(bindingEpoch: string, peerId: string, payload: { text: string; choices: unknown[] }, expiresAt: number): void {
    this.db.prepare('DELETE FROM routing_clarifications WHERE expires_at<=?').run(now())
    this.db.prepare(`INSERT INTO routing_clarifications VALUES (?,?,?,?) ON CONFLICT(binding_epoch,peer_id)
      DO UPDATE SET payload_json=excluded.payload_json,expires_at=excluded.expires_at`)
      .run(bindingEpoch, peerId, json({ ...payload, text: safeRouteText(payload.text, 4000) }), expiresAt)
  }

  clearRoutingClarification(bindingEpoch: string, peerId: string): void {
    this.db.prepare('DELETE FROM routing_clarifications WHERE binding_epoch=? AND peer_id=?').run(bindingEpoch, peerId)
  }

  putConsumer(spec: ConsumerSpec): void {
    this.db.prepare(`INSERT INTO consumers VALUES (?, ?, ?) ON CONFLICT(consumer_id) DO UPDATE SET spec_json=excluded.spec_json,updated_at=excluded.updated_at`)
      .run(spec.consumerId, json(spec), now())
  }

  getConsumer(consumerId: string): ConsumerSpec | undefined {
    const row = this.db.prepare('SELECT spec_json FROM consumers WHERE consumer_id=?').get(consumerId) as { spec_json: string } | undefined
    return row ? JSON.parse(row.spec_json) as ConsumerSpec : undefined
  }

  putTarget(target: RouteTarget, consumerId?: string): void {
    this.db.prepare(`INSERT INTO targets VALUES (?, ?, ?, ?) ON CONFLICT(target_id) DO UPDATE SET consumer_id=excluded.consumer_id,target_json=excluded.target_json,updated_at=excluded.updated_at`)
      .run(target.targetId, consumerId ?? null, json(target), now())
  }
  getTarget(targetId: string): RouteTarget | undefined {
    const row = this.db.prepare('SELECT target_json FROM targets WHERE target_id=?').get(targetId) as { target_json: string } | undefined
    return row ? JSON.parse(row.target_json) as RouteTarget : undefined
  }
  listTargets(): RouteTarget[] {
    return (this.db.prepare('SELECT target_json FROM targets ORDER BY target_id').all() as { target_json: string }[]).map(row => JSON.parse(row.target_json) as RouteTarget)
  }
  removeTarget(targetId: string): void { this.db.prepare('DELETE FROM targets WHERE target_id=?').run(targetId) }
  saveInboxCapability(targetId: string, accessVersion?: string): void {
    if (accessVersion === undefined) {
      this.db.prepare('DELETE FROM inbox_capabilities WHERE target_id=?').run(targetId)
      return
    }
    this.transaction(() => {
      this.db.prepare(`INSERT INTO inbox_capabilities VALUES (?, ?) ON CONFLICT(target_id)
        DO UPDATE SET access_version=excluded.access_version`).run(targetId, accessVersion)
      this.db.prepare(`UPDATE inbound_inbox SET status='revoked',payload_json='null',lease_owner=NULL,lease_until=NULL
        WHERE target_id=? AND access_version!=? AND status IN ('pending','leased')`).run(targetId, accessVersion)
    })
  }
  getInboxCapability(targetId: string): { target: RouteTarget; accessVersion: string } | undefined {
    const row = this.db.prepare(`SELECT c.access_version,t.target_json FROM inbox_capabilities c JOIN targets t USING (target_id)
      WHERE t.target_id=?`).get(targetId) as { access_version: string; target_json: string } | undefined
    return row ? { accessVersion: row.access_version, target: JSON.parse(row.target_json) as RouteTarget } : undefined
  }

  createAccessRequest(input: AccessRequestInput): AccessRequestRecord {
    const createdAt = input.createdAt ?? now()
    const normalized = [...new Set(input.spec.permissions)].sort()
    const prior = (this.db.prepare(`SELECT request_id FROM access_requests WHERE consumer_id=? AND binding_epoch=? AND target_id IS ? AND spec_json=? ORDER BY created_at LIMIT 1`)
      .get(input.consumerId, input.spec.bindingEpoch, input.targetId ?? input.spec.targetId ?? null, json({ ...input.spec, permissions: normalized })) as { request_id: string } | undefined)
    if (prior) return this.getAccessRequest(prior.request_id)!
    const spec = { ...input.spec, permissions: normalized }
    this.db.prepare(`INSERT OR IGNORE INTO access_requests VALUES (?, ?, ?, ?, ?, 'pending', ?, NULL)`)
      .run(input.requestId, input.consumerId, input.targetId ?? input.spec.targetId ?? null, input.spec.bindingEpoch, json(spec), createdAt)
    return this.getAccessRequest(input.requestId)!
  }
  getAccessRequest(requestId: string): AccessRequestRecord | undefined {
    const row = this.db.prepare('SELECT * FROM access_requests WHERE request_id=?').get(requestId) as any
    return row && ({ requestId: row.request_id, consumerId: row.consumer_id, ...(row.target_id == null ? {} : { targetId: row.target_id }), spec: JSON.parse(row.spec_json), status: row.status, createdAt: row.created_at, ...(row.decided_at == null ? {} : { decidedAt: row.decided_at }) })
  }
  exclusiveAccess(bindingEpoch: string): ExclusiveAccess | undefined {
    const row = this.db.prepare('SELECT request_id,conversation_id,revision FROM exclusive_access WHERE binding_epoch=?').get(bindingEpoch) as
      { request_id: string; conversation_id: string; revision: string } | undefined
    if (!row) return undefined
    const request = this.getAccessRequest(row.request_id)
    return request ? { request, conversationId: row.conversation_id, revision: row.revision } : undefined
  }

  modeSettings(bindingEpoch: string): ChannelModeSettings & { modeRevision: number } {
    const row = this.db.prepare('SELECT * FROM channel_modes WHERE binding_epoch=?').get(bindingEpoch) as
      { revision: number; mode_revision: number; inbound_plugins: string; push_restricted: number; push_plugins: string } | undefined
    const pushPlugins = row ? JSON.parse(row.push_plugins) as string[] : [...new Set(this.listAccessRequests({
      bindingEpoch, status: 'approved',
    }).filter(request => request.spec.permissions.some(permission => permission === 'send.text' || permission === 'send.file'))
      .map(request => request.consumerId))]
    return { mode: this.exclusiveAccess(bindingEpoch) ? 'exclusive' : 'normal',
      bindingId: createHash('sha256').update(bindingEpoch).digest('hex'), revision: row?.revision ?? 0, modeRevision: row?.mode_revision ?? 0,
      inboundPlugins: row ? JSON.parse(row.inbound_plugins) as string[] : [],
      pushRestricted: row ? Boolean(row.push_restricted) : true, pushPlugins }
  }

  configureMode(bindingEpoch: string, update: ChannelModeUpdate, owner?: ExclusiveAccess): boolean {
    return this.transaction(() => {
      const current = this.modeSettings(bindingEpoch)
      if (current.revision !== update.expectedRevision || current.bindingId !== update.bindingId) return false
      const previous = this.exclusiveAccess(bindingEpoch)
      const changed = previous?.request.requestId !== owner?.request.requestId
      if (changed) {
        this.db.prepare('DELETE FROM exclusive_access WHERE binding_epoch=?').run(bindingEpoch)
        if (previous) {
          this.db.prepare("UPDATE access_requests SET status='pending',decided_at=NULL WHERE request_id=?")
            .run(previous.request.requestId)
          this.db.prepare('DELETE FROM grants WHERE request_id=?').run(previous.request.requestId)
        }
        this.db.prepare(`UPDATE inbound_inbox SET status='revoked',payload_json='null',lease_owner=NULL,lease_until=NULL
          WHERE binding_epoch=? AND status IN ('pending','leased')`).run(bindingEpoch)
        this.db.prepare("UPDATE reply_waits SET status='cancelled' WHERE binding_epoch=? AND status='waiting'").run(bindingEpoch)
        this.db.prepare('DELETE FROM routing_clarifications WHERE binding_epoch=?').run(bindingEpoch)
        if (owner) {
          const { request } = owner
          this.db.prepare("UPDATE access_requests SET status='approved',decided_at=? WHERE request_id=?").run(now(), request.requestId)
          this.db.prepare('INSERT INTO exclusive_access VALUES (?,?,?,?)')
            .run(bindingEpoch, request.requestId, owner.conversationId, owner.revision)
        }
      }
      this.db.prepare(`INSERT INTO channel_modes VALUES (?,?,?,?,?,?) ON CONFLICT(binding_epoch) DO UPDATE SET
        revision=excluded.revision,mode_revision=excluded.mode_revision,inbound_plugins=excluded.inbound_plugins,
        push_restricted=excluded.push_restricted,push_plugins=excluded.push_plugins`)
        .run(bindingEpoch, current.revision + 1, current.modeRevision + Number(changed), json(update.inboundPlugins),
          Number(update.pushRestricted), json(update.pushPlugins))
      return true
    })
  }

  private retireBusinessAccess(bindingEpoch: string, at = now()): void {
    this.db.prepare("UPDATE access_requests SET status='revoked',decided_at=? WHERE binding_epoch=? AND status='approved'").run(at, bindingEpoch)
    this.db.prepare('DELETE FROM grants WHERE binding_epoch=?').run(bindingEpoch)
    this.db.prepare(`UPDATE inbound_inbox SET status='revoked',payload_json='null',lease_owner=NULL,lease_until=NULL
      WHERE binding_epoch=? AND receive_permission IS NOT NULL AND status IN ('pending','leased')`).run(bindingEpoch)
    this.db.prepare("UPDATE reply_waits SET status='cancelled' WHERE binding_epoch=? AND status='waiting' AND target_id IN (SELECT target_id FROM targets)").run(bindingEpoch)
    this.db.prepare('DELETE FROM routing_clarifications WHERE binding_epoch=?').run(bindingEpoch)
    this.db.prepare('DELETE FROM exclusive_access WHERE binding_epoch=?').run(bindingEpoch)
  }

  decideAccessRequest(input: { requestId: string; status: Exclude<AccessRequestStatus, 'pending'>; decidedAt?: number;
    exclusive?: { expectedRequestId: string | null; conversationId: string; revision: string } }): AccessRequestRecord | undefined {
    const changed = this.transaction(() => {
      const row = this.db.prepare('SELECT * FROM access_requests WHERE request_id=?').get(input.requestId) as any
      if (!row) return false
      if (input.status === 'approved' && !['pending', 'denied', 'revoked'].includes(row.status)) return false
      if (input.status === 'denied' && row.status !== 'pending') return false
      const decidedAt = input.decidedAt ?? now()
      if (input.exclusive && (this.exclusiveAccess(row.binding_epoch)?.request.requestId ?? null) !== input.exclusive.expectedRequestId) return false
      if (input.status === 'revoked') {
        if (row.status !== 'approved') return false
        this.db.prepare('DELETE FROM grants WHERE request_id=?').run(input.requestId)
        if (this.exclusiveAccess(row.binding_epoch)?.request.requestId === input.requestId) this.retireBusinessAccess(row.binding_epoch, decidedAt)
      }
      if (input.status === 'approved') {
        if (input.exclusive) {
          this.retireBusinessAccess(row.binding_epoch, decidedAt)
          this.db.prepare('INSERT INTO exclusive_access VALUES (?,?,?,?)').run(row.binding_epoch, input.requestId, input.exclusive.conversationId, input.exclusive.revision)
        }
        const spec = JSON.parse(row.spec_json) as AccessSpec
        const grant = this.db.prepare('INSERT OR IGNORE INTO grants(consumer_id,target_id,binding_epoch,permission,granted_at,request_id) VALUES (?, ?, ?, ?, ?, ?)')
        for (const permission of spec.permissions) grant.run(row.consumer_id, row.target_id ?? '', row.binding_epoch, permission, decidedAt, input.requestId)
      }
      this.db.prepare(`UPDATE access_requests SET status=?,decided_at=? WHERE request_id=?`)
        .run(input.status, decidedAt, input.requestId)
      return true
    })
    return changed ? this.getAccessRequest(input.requestId) : undefined
  }
  revokeRequest(requestId: string, revokedAt = now()): boolean {
    return this.decideAccessRequest({ requestId, status: 'revoked', decidedAt: revokedAt })?.status === 'revoked'
  }
  listAccessRequests(query: AccessRequestQuery = {}): AccessRequestRecord[] {
    const where: string[] = [], params: SQLInputValue[] = []
    if (query.consumerId) { where.push('consumer_id=?'); params.push(query.consumerId) }
    if (query.bindingEpoch !== undefined) { where.push('binding_epoch=?'); params.push(query.bindingEpoch) }
    if (query.status) { where.push('status=?'); params.push(query.status) }
    const sql = `SELECT request_id FROM access_requests${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC`
    return (this.db.prepare(sql).all(...params) as { request_id: string }[]).map(row => this.getAccessRequest(row.request_id)!)
  }

  grant(input: GrantInput): void {
    this.db.prepare(`INSERT OR IGNORE INTO grants(consumer_id,target_id,binding_epoch,permission,granted_at,request_id) VALUES (?, ?, ?, ?, ?, '')`)
      .run(input.consumerId, input.targetId ?? '', input.bindingEpoch, input.permission, input.grantedAt ?? now())
  }
  revokeGrant(input: Omit<GrantInput, 'grantedAt'>): void {
    this.db.prepare('DELETE FROM grants WHERE consumer_id=? AND target_id=? AND binding_epoch=? AND permission=?')
      .run(input.consumerId, input.targetId ?? '', input.bindingEpoch, input.permission)
  }
  hasGrant(input: Omit<GrantInput, 'grantedAt'>): boolean {
    return !!this.db.prepare('SELECT 1 FROM grants WHERE consumer_id=? AND target_id=? AND binding_epoch=? AND permission=?')
      .get(input.consumerId, input.targetId ?? '', input.bindingEpoch, input.permission)
  }
  getAccess(query: { consumerId: string; bindingEpoch: string; targetId?: string }): GrantInput[] {
    const rows = this.db.prepare(`SELECT consumer_id,target_id,binding_epoch,permission,granted_at FROM grants WHERE consumer_id=? AND binding_epoch=? AND (target_id='' OR target_id=?) ORDER BY target_id,permission`)
      .all(query.consumerId, query.bindingEpoch, query.targetId ?? '') as any[]
    return rows.map(row => ({ consumerId: row.consumer_id, ...(row.target_id === '' ? {} : { targetId: row.target_id }), bindingEpoch: row.binding_epoch, permission: row.permission, grantedAt: row.granted_at }))
  }

  claimInbound(input: InboundClaim, onClaim?: () => void): boolean {
    return this.transaction(() => {
      const timestamp = now()
      if (input.waitId && !this.db.prepare(`SELECT 1 FROM reply_waits WHERE wait_id=? AND binding_epoch=? AND peer_id=? AND status='waiting' AND expires_at>?`)
        .get(input.waitId, input.bindingEpoch, input.peerId, timestamp)) return false
      const result = this.db.prepare('INSERT OR IGNORE INTO inbound_receipts VALUES (?, ?, ?, ?, ?)')
        .run(input.bindingEpoch, input.peerId, input.messageId, input.requestId, timestamp)
      if (Number(result.changes) !== 1) return false
      if (input.waitId) {
        const claimed = this.db.prepare(`UPDATE reply_waits SET status='answered',answered_at=? WHERE wait_id=? AND binding_epoch=? AND peer_id=? AND status='waiting' AND expires_at>?`)
          .run(timestamp, input.waitId, input.bindingEpoch, input.peerId, timestamp)
        if (Number(claimed.changes) !== 1) {
          this.db.prepare('DELETE FROM inbound_receipts WHERE binding_epoch=? AND peer_id=? AND message_id=?')
            .run(input.bindingEpoch, input.peerId, input.messageId)
          return false
        }
      }
      onClaim?.()
      return true
    })
  }
  hasInbound(input: { bindingEpoch: string; peerId: string; messageId: string }): boolean {
    return !!this.db.prepare('SELECT 1 FROM inbound_receipts WHERE binding_epoch=? AND peer_id=? AND message_id=?')
      .get(input.bindingEpoch, input.peerId, input.messageId)
  }

  /** Store receipt, consume an optional reply wait, and enqueue work in one transaction. */
  enqueueInbound(input: InboundClaim & { targetId: string; interactionId: string; destinationRef?: string; title?: string;
    accessVersion?: string; receivePermission?: ReceivePermission; payload: unknown; receivedAt?: number;
    routeTrace?: Pick<RouteInput, 'userText' | 'decision' | 'strategy' | 'outcome'>; linkClawbot?: boolean }): { accepted: boolean; duplicate: boolean } {
    return this.transaction(() => {
      const timestamp = input.receivedAt ?? now()
      if (this.db.prepare('SELECT 1 FROM inbound_receipts WHERE binding_epoch=? AND peer_id=? AND message_id=?')
        .get(input.bindingEpoch, input.peerId, input.messageId)) return { accepted: false, duplicate: true }
      this.expireInbox(timestamp)
      const pending = this.db.prepare(`SELECT COUNT(*) AS n FROM inbound_inbox WHERE binding_epoch=?
        AND peer_id=? AND status IN ('pending','leased')`).get(input.bindingEpoch, input.peerId) as { n: number }
      if (pending.n >= MAX_ACTIVE_INBOX_ITEMS) return { accepted: false, duplicate: false }
      if (input.waitId && !this.db.prepare(`SELECT 1 FROM reply_waits WHERE wait_id=? AND binding_epoch=? AND peer_id=?
        AND interaction_id=? AND target_id=? AND status='waiting' AND expires_at>?`)
        .get(input.waitId, input.bindingEpoch, input.peerId, input.interactionId, input.targetId, timestamp)) {
        return { accepted: false, duplicate: false }
      }
      const interaction = this.db.prepare('SELECT binding_epoch,peer_id,target_id FROM interactions WHERE interaction_id=?').get(input.interactionId) as any
      if (interaction && (interaction.binding_epoch !== input.bindingEpoch || interaction.peer_id !== input.peerId || interaction.target_id !== input.targetId))
        return { accepted: false, duplicate: false }
      if (!interaction) this.db.prepare(`INSERT INTO interactions VALUES (?, ?, ?, ?, ?, NULL, ?, 'active', ?, ?)`)
        .run(input.interactionId, input.bindingEpoch, input.peerId, input.targetId, input.destinationRef ?? input.peerId, input.title ?? null, timestamp, timestamp)
      const inserted = this.db.prepare('INSERT OR IGNORE INTO inbound_receipts VALUES (?, ?, ?, ?, ?)')
        .run(input.bindingEpoch, input.peerId, input.messageId, input.requestId, timestamp)
      if (Number(inserted.changes) !== 1) return { accepted: false, duplicate: true }
      if (input.waitId) {
        const claimed = this.db.prepare(`UPDATE reply_waits SET status='answered',answered_at=? WHERE wait_id=? AND binding_epoch=? AND peer_id=? AND status='waiting' AND expires_at>?`)
          .run(timestamp, input.waitId, input.bindingEpoch, input.peerId, timestamp)
        if (Number(claimed.changes) !== 1) throw new Error('Reply wait changed while accepting inbound message')
      }
      this.db.prepare(`INSERT INTO inbound_inbox(inbox_id,binding_epoch,peer_id,target_id,interaction_id,message_id,request_id,access_version,receive_permission,payload_json,available_at,created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(input.requestId, input.bindingEpoch, input.peerId, input.targetId, input.interactionId, input.messageId, input.requestId,
          input.accessVersion ?? null, input.receivePermission ?? null, json(input.payload), timestamp, timestamp)
      if (input.routeTrace) {
        this.putRoute({ bindingEpoch: input.bindingEpoch, peerId: input.peerId, messageId: input.messageId,
          requestId: input.requestId, targetId: input.targetId, interactionId: input.interactionId, accessVersion: input.accessVersion,
          ...input.routeTrace })
        if (input.routeTrace.decision === 'confirm' || input.routeTrace.decision === 'invoke') {
          this.clearRoutingClarification(input.bindingEpoch, input.peerId)
        }
      }
      if (input.linkClawbot) {
        this.linkClawbotRoute(input.bindingEpoch, input.peerId, input.messageId, input.requestId, input.interactionId, 'queued')
        this.clearRoutingClarification(input.bindingEpoch, input.peerId)
      }
      return { accepted: true, duplicate: false }
    })
  }

  /** Claim only the oldest unfinished item for this authenticated conversation. */
  claimInbox(input: { bindingEpoch: string; peerId: string; targetId: string; interactionId?: string; workerId: string; leaseMs: number;
    accessVersion?: string; permissions?: readonly ReceivePermission[]; at?: number }): InboxRecord | undefined {
    if (!Number.isInteger(input.leaseMs) || input.leaseMs < 1) throw new Error('leaseMs must be a positive integer')
    const at = input.at ?? now()
    if (input.permissions && input.permissions.length === 0) return undefined
    return this.transaction(() => {
      this.expireInbox(at)
      const filters: string[] = []
      const params: SQLInputValue[] = [input.bindingEpoch, input.peerId, input.targetId]
      if (input.interactionId !== undefined) {
        filters.push('i.interaction_id=?')
        params.push(input.interactionId)
      }
      if (input.accessVersion !== undefined) { filters.push('i.access_version=?'); params.push(input.accessVersion) }
      if (input.permissions !== undefined) {
        filters.push(`i.receive_permission IN (${input.permissions.map(() => '?').join(',')})`)
        params.push(...input.permissions)
        if (!input.permissions.includes('inbound.auto')) filters.push("COALESCE(json_extract(i.payload_json, '$.requireAuto'), 0)=0")
      }
      params.push(at, at)
      const row = this.db.prepare(`SELECT i.* FROM inbound_inbox i
        WHERE i.binding_epoch=? AND i.peer_id=? AND i.target_id=? AND i.status IN ('pending','leased')
          ${filters.map(filter => `AND ${filter}`).join(' ')}
          AND i.available_at<=? AND (i.status='pending' OR i.lease_until<=?)
          AND NOT EXISTS (SELECT 1 FROM inbound_inbox p WHERE p.binding_epoch=i.binding_epoch AND p.peer_id=i.peer_id
            AND p.interaction_id=i.interaction_id AND p.status IN ('pending','leased')
            AND (p.created_at<i.created_at OR (p.created_at=i.created_at AND p.rowid<i.rowid)))
        ORDER BY i.created_at,i.rowid LIMIT 1`).get(...params) as any
      if (!row) return undefined
      const result = this.db.prepare(`UPDATE inbound_inbox SET status='leased',lease_owner=?,lease_until=?,attempts=attempts+1
        WHERE inbox_id=? AND status!='acked' AND available_at<=? AND (status='pending' OR lease_until<=?)`)
        .run(input.workerId, at + input.leaseMs, row.inbox_id, at, at)
      if (Number(result.changes) !== 1) return undefined
      return this.inboxRecord(this.db.prepare('SELECT * FROM inbound_inbox WHERE inbox_id=?').get(row.inbox_id) as any)
    })
  }

  ackInbox(input: { inboxId: string; workerId: string; at?: number }): boolean {
    const at = input.at ?? now()
    return Number(this.db.prepare(`UPDATE inbound_inbox SET status='acked',payload_json='null',lease_owner=NULL,lease_until=NULL WHERE inbox_id=? AND status='leased' AND lease_owner=? AND lease_until>?`)
      .run(input.inboxId, input.workerId, at).changes) === 1
  }
  releaseInbox(input: { inboxId: string; workerId: string; retryAt?: number; backoffMs?: number; at?: number }): boolean {
    const at = input.at ?? now()
    const row = this.db.prepare('SELECT attempts,lease_until FROM inbound_inbox WHERE inbox_id=? AND status=\'leased\' AND lease_owner=?').get(input.inboxId, input.workerId) as { attempts: number; lease_until: number } | undefined
    if (!row) return false
    if (row.lease_until <= at) return false
    const retryAt = input.retryAt ?? at + Math.max(0, input.backoffMs ?? Math.min(60_000, 500 * (2 ** Math.min(row.attempts - 1, 7))))
    return Number(this.db.prepare(`UPDATE inbound_inbox SET status='pending',available_at=?,lease_owner=NULL,lease_until=NULL WHERE inbox_id=? AND status='leased' AND lease_owner=? AND lease_until>?`)
      .run(retryAt, input.inboxId, input.workerId, at).changes) === 1
  }
  getInboxClaim(input: { inboxId: string; workerId: string; at?: number }): InboxRecord | undefined {
    const at = input.at ?? now()
    const row = this.db.prepare(`SELECT * FROM inbound_inbox WHERE inbox_id=? AND status='leased' AND lease_owner=? AND lease_until>?`)
      .get(input.inboxId, input.workerId, at) as any
    return row && this.inboxRecord(row)
  }
  renewInboxLease(input: { inboxId: string; workerId: string; leaseMs: number }): boolean {
    const at = now()
    return Number(this.db.prepare(`UPDATE inbound_inbox SET lease_until=?
      WHERE inbox_id=? AND status='leased' AND lease_owner=? AND lease_until>?`)
      .run(at + input.leaseMs, input.inboxId, input.workerId, at).changes) === 1
  }
  revokeInboxPermission(bindingEpoch: string, targetId: string, permission: ReceivePermission): void {
    this.db.prepare(`UPDATE inbound_inbox SET status='revoked',payload_json='null',lease_owner=NULL,lease_until=NULL
      WHERE binding_epoch=? AND target_id=? AND status IN ('pending','leased')
        AND (receive_permission=? OR (?='inbound.auto' AND json_extract(payload_json, '$.requireAuto')=1))`)
      .run(bindingEpoch, targetId, permission, permission)
  }
  /** Eligible conversation heads, including leases that expired and need a wake-up. */
  listPendingInboxConversations(at = now()): Array<{ bindingEpoch: string; peerId: string; targetId: string; interactionId: string; accessVersion?: string; receivePermission?: ReceivePermission }> {
    this.expireInbox(at)
    return (this.db.prepare(`SELECT i.binding_epoch,i.peer_id,i.target_id,i.interaction_id,i.access_version,i.receive_permission FROM inbound_inbox i
      WHERE i.status IN ('pending','leased') AND i.available_at<=? AND (i.status='pending' OR i.lease_until<=?)
        AND NOT EXISTS (SELECT 1 FROM inbound_inbox p WHERE p.binding_epoch=i.binding_epoch AND p.peer_id=i.peer_id
          AND p.interaction_id=i.interaction_id AND p.status IN ('pending','leased')
          AND (p.created_at<i.created_at OR (p.created_at=i.created_at AND p.rowid<i.rowid)))
      ORDER BY i.created_at,i.rowid`).all(at, at) as any[])
      .map(row => ({ bindingEpoch: row.binding_epoch, peerId: row.peer_id, targetId: row.target_id, interactionId: row.interaction_id,
        ...(row.access_version == null ? {} : { accessVersion: row.access_version }), ...(row.receive_permission == null ? {} : { receivePermission: row.receive_permission }) }))
  }
  private expireInbox(at: number): void {
    this.db.prepare(`UPDATE inbound_inbox SET status='expired',payload_json='null',lease_owner=NULL,lease_until=NULL
      WHERE status IN ('pending','leased') AND (lease_until IS NULL OR lease_until<=?) AND (created_at<=? OR attempts>=?)`)
      .run(at, at - MAX_INBOX_AGE_MS, MAX_INBOX_ATTEMPTS)
  }
  private inboxRecord(row: any): InboxRecord {
    return { inboxId: row.inbox_id, bindingEpoch: row.binding_epoch, peerId: row.peer_id, targetId: row.target_id, interactionId: row.interaction_id,
      ...(row.access_version == null ? {} : { accessVersion: row.access_version }), ...(row.receive_permission == null ? {} : { receivePermission: row.receive_permission }),
      messageId: row.message_id, requestId: row.request_id, payload: JSON.parse(row.payload_json), attempts: row.attempts,
      availableAt: row.available_at, ...(row.lease_owner == null ? {} : { leaseOwner: row.lease_owner }), ...(row.lease_until == null ? {} : { leaseUntil: row.lease_until }) }
  }

  createOutbound(input: OutboundInput): CreateOutboundResult {
    if (!Number.isInteger(input.partCount) || input.partCount < 1) throw new Error('partCount must be a positive integer')
    const prior = this.db.prepare('SELECT * FROM outbound_deliveries WHERE binding_epoch=? AND consumer_id=? AND idempotency_key=?')
      .get(input.bindingEpoch, input.consumerId, input.idempotencyKey) as any
    if (prior) return { kind: prior.content_hash === input.contentHash ? 'existing' : 'conflict', receipt: this.receipt(prior) }
    this.db.prepare(`INSERT INTO outbound_deliveries VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?)`)
      .run(input.deliveryId, input.bindingEpoch, input.consumerId, input.peerId, input.idempotencyKey, input.contentHash, input.partCount, input.createdAt ?? now())
    const part = this.db.prepare('INSERT INTO delivery_parts VALUES (?, ?, ?)')
    for (let index = 0; index < input.partCount; index++) part.run(input.deliveryId, index, 'queued')
    const row = this.db.prepare('SELECT * FROM outbound_deliveries WHERE delivery_id=?').get(input.deliveryId) as any
    return { kind: 'created', receipt: this.receipt(row) }
  }
  retryUnsentOutbound(deliveryId: string): boolean {
    return this.transaction(() => {
      const update = this.db.prepare(`UPDATE outbound_deliveries SET status='queued' WHERE delivery_id=? AND status='blocked'
        AND NOT EXISTS (SELECT 1 FROM delivery_parts WHERE delivery_id=? AND status NOT IN ('blocked','queued'))`)
        .run(deliveryId, deliveryId)
      if (Number(update.changes) !== 1) return false
      this.db.prepare("UPDATE delivery_parts SET status='queued' WHERE delivery_id=?").run(deliveryId)
      return true
    })
  }
  private receipt(row: any): DeliveryReceipt {
    const accepted = this.db.prepare(`SELECT COUNT(*) AS n FROM delivery_parts WHERE delivery_id=? AND status='accepted'`).get(row.delivery_id) as { n: number }
    return { deliveryId: row.delivery_id, status: row.status, partCount: row.part_count, acceptedParts: Number(accepted.n) }
  }
  updateOutboundPart(deliveryId: string, partIndex: number, status: Extract<DeliveryStatus, 'in_flight' | 'accepted' | 'blocked' | 'unknown'>): DeliveryReceipt | undefined {
    const row = this.transaction(() => {
      const delivery = this.db.prepare('SELECT part_count FROM outbound_deliveries WHERE delivery_id=?').get(deliveryId) as { part_count: number } | undefined
      if (!delivery || !Number.isInteger(partIndex) || partIndex < 0 || partIndex >= delivery.part_count) return undefined
      const result = this.db.prepare('UPDATE delivery_parts SET status=? WHERE delivery_id=? AND part_index=?').run(status, deliveryId, partIndex)
      if (Number(result.changes) !== 1) return undefined
      const counts = this.db.prepare(`SELECT COUNT(*) AS total, SUM(status='accepted') AS accepted, SUM(status='blocked') AS blocked, SUM(status='unknown') AS unknown, SUM(status='in_flight') AS inflight FROM delivery_parts WHERE delivery_id=?`).get(deliveryId) as any
      const next: DeliveryStatus = Number(counts.accepted) === delivery.part_count ? 'accepted'
        : Number(counts.unknown) > 0 ? 'unknown'
          : Number(counts.blocked) === delivery.part_count ? 'blocked'
            : Number(counts.accepted) > 0 && Number(counts.accepted) + Number(counts.blocked) === delivery.part_count ? 'partial'
              : Number(counts.inflight) > 0 ? 'in_flight' : 'queued'
      this.db.prepare('UPDATE outbound_deliveries SET status=? WHERE delivery_id=?').run(next, deliveryId)
      return this.db.prepare('SELECT * FROM outbound_deliveries WHERE delivery_id=?').get(deliveryId) as any
    })
    return row && this.receipt(row)
  }
  setOutboundStatus(deliveryId: string, status: DeliveryStatus): DeliveryReceipt | undefined {
    this.db.prepare('UPDATE outbound_deliveries SET status=? WHERE delivery_id=?').run(status, deliveryId)
    const row = this.db.prepare('SELECT * FROM outbound_deliveries WHERE delivery_id=?').get(deliveryId) as any
    return row && this.receipt(row)
  }
  getOutbound(deliveryId: string): DeliveryReceipt | undefined {
    const row = this.db.prepare('SELECT * FROM outbound_deliveries WHERE delivery_id=?').get(deliveryId) as any
    return row && this.receipt(row)
  }
  getOutboundRecord(deliveryId: string): OutboundRecord | undefined {
    const row = this.db.prepare('SELECT * FROM outbound_deliveries WHERE delivery_id=?').get(deliveryId) as any
    return row && this.outboundRecord(row)
  }
  listOutbound(query: OutboundQuery = {}): OutboundRecord[] {
    const where: string[] = [], params: SQLInputValue[] = []
    if (query.bindingEpoch !== undefined) { where.push('binding_epoch=?'); params.push(query.bindingEpoch) }
    if (query.consumerId) { where.push('consumer_id=?'); params.push(query.consumerId) }
    return (this.db.prepare(`SELECT * FROM outbound_deliveries${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at`).all(...params) as any[]).map(row => this.outboundRecord(row))
  }
  /** Mark work interrupted by a process restart without replaying bytes we did not persist. */
  recoverOutboundAfterRestart(): void {
    this.transaction(() => {
      this.db.prepare(`UPDATE delivery_parts SET status='blocked' WHERE status='queued'`).run()
      this.db.prepare(`UPDATE delivery_parts SET status='unknown' WHERE status='in_flight'`).run()
      for (const row of this.db.prepare('SELECT delivery_id,part_count FROM outbound_deliveries WHERE status IN (\'queued\', \'in_flight\')').all() as any[]) {
        const counts = this.db.prepare(`SELECT SUM(status='accepted') AS accepted, SUM(status='blocked') AS blocked, SUM(status='unknown') AS unknown FROM delivery_parts WHERE delivery_id=?`)
          .get(row.delivery_id) as any
        const next: DeliveryStatus = Number(counts.unknown) > 0 ? 'unknown'
          : Number(counts.accepted) === row.part_count ? 'accepted'
            : Number(counts.blocked) === row.part_count ? 'blocked'
              : Number(counts.accepted) > 0 ? 'partial' : 'blocked'
        this.db.prepare('UPDATE outbound_deliveries SET status=? WHERE delivery_id=?').run(next, row.delivery_id)
      }
    })
  }
  private outboundRecord(row: any): OutboundRecord {
    return { deliveryId: row.delivery_id, bindingEpoch: row.binding_epoch, consumerId: row.consumer_id, peerId: row.peer_id, idempotencyKey: row.idempotency_key, contentHash: row.content_hash, partCount: row.part_count, createdAt: row.created_at, receipt: this.receipt(row) }
  }

  createInteraction(input: { interactionId: string; bindingEpoch: string; peerId: string; targetId: string; destinationRef: string; stateRef?: string; title?: string; createdAt?: number }): void {
    const timestamp = input.createdAt ?? now()
    this.db.prepare(`INSERT INTO interactions VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`)
      .run(input.interactionId, input.bindingEpoch, input.peerId, input.targetId, input.destinationRef, input.stateRef ?? null, input.title ?? null, timestamp, timestamp)
  }
  getInteraction(interactionId: string): Record<string, unknown> | undefined {
    const row = this.db.prepare('SELECT * FROM interactions WHERE interaction_id=?').get(interactionId) as any
    return row && { interactionId: row.interaction_id, bindingEpoch: row.binding_epoch, peerId: row.peer_id, targetId: row.target_id, destinationRef: row.destination_ref, stateRef: row.state_ref ?? undefined, title: row.title ?? undefined, status: row.status, createdAt: row.created_at, updatedAt: row.updated_at }
  }
  updateInteractionContext(interactionId: string, title: string, stateRef?: string): void {
    this.db.prepare('UPDATE interactions SET title=?,state_ref=COALESCE(?,state_ref),updated_at=? WHERE interaction_id=?')
      .run(title, stateRef ?? null, now(), interactionId)
  }
  listActiveInteractions(bindingEpoch: string, peerId: string, limit = 100): Array<{ interactionId: string; targetId: string; title?: string; stateRef?: string }> {
    const count = Math.max(1, Math.min(500, Math.trunc(limit)))
    return (this.db.prepare(`SELECT interaction_id,target_id,title,state_ref FROM interactions
      WHERE binding_epoch=? AND peer_id=? AND status='active' ORDER BY updated_at DESC,created_at DESC LIMIT ?`)
      .all(bindingEpoch, peerId, count).reverse() as any[]).map(row => ({ interactionId: row.interaction_id, targetId: row.target_id,
        ...(row.title == null ? {} : { title: row.title }), ...(row.state_ref == null ? {} : { stateRef: row.state_ref }) }))
  }
  createReplyWait(input: ReplyWaitInput): ReplyWaitReceipt {
    this.db.prepare(`INSERT INTO reply_waits VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', ?, NULL)`)
      .run(input.waitId, input.interactionId, input.bindingEpoch, input.peerId, input.targetId, json(input.prompt), input.expiresAt, input.createdAt ?? now())
    return { waitId: input.waitId, status: 'waiting' }
  }
  commitInboxPrompt(input: ReplyWaitInput, queue: () => DeliveryReceipt): DeliveryReceipt {
    return this.transaction(() => {
      this.createReplyWait(input)
      this.updateInteractionContext(input.interactionId, input.prompt.taskLabel, input.prompt.stateRef)
      return queue()
    })
  }
  getReplyWait(waitId: string): ReplyWaitRecord | undefined {
    const row = this.db.prepare('SELECT * FROM reply_waits WHERE wait_id=?').get(waitId) as any
    return row && this.waitRecord(row)
  }
  listOpenWaits(bindingEpoch: string, peerId: string): ReplyWaitRecord[] {
    const rows = this.db.prepare(`SELECT * FROM reply_waits WHERE binding_epoch=? AND peer_id=? AND status='waiting' AND expires_at>? ORDER BY created_at`)
      .all(bindingEpoch, peerId, now()) as any[]
    return rows.map(row => this.waitRecord(row))
  }
  claimReplyWait(waitId: string, bindingEpoch: string, peerId: string, answeredAt = now()): boolean {
    return Number(this.db.prepare(`UPDATE reply_waits SET status='answered',answered_at=? WHERE wait_id=? AND binding_epoch=? AND peer_id=? AND status='waiting' AND expires_at>?`)
      .run(answeredAt, waitId, bindingEpoch, peerId, answeredAt).changes) === 1
  }
  finishReplyWait(waitId: string, status: 'expired' | 'cancelled', at = now()): boolean {
    return Number(this.db.prepare(`UPDATE reply_waits SET status=?,answered_at=? WHERE wait_id=? AND status='waiting'`)
      .run(status, at, waitId).changes) === 1
  }
  private waitRecord(row: any): ReplyWaitRecord {
    return { waitId: row.wait_id, interactionId: row.interaction_id, bindingEpoch: row.binding_epoch, peerId: row.peer_id, targetId: row.target_id, prompt: JSON.parse(row.prompt), expiresAt: row.expires_at, status: row.status, createdAt: row.created_at, ...(row.answered_at == null ? {} : { answeredAt: row.answered_at }) }
  }
}
