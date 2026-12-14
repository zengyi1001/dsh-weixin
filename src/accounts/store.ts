import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { ChannelError } from '../channel/delivery.js'
import {
  defaultAccountRouting,
  normalizeAccountRouting,
  type WeixinAccountConfig,
  type WeixinAccountConfigUpdate,
  type WeixinAccountRouting,
} from './types.js'

interface AccountRow {
  account_id: string
  binding_epoch: string
  label: string
  enabled: number
  allow_push: number
  routing_json: string
  inbound_plugins_json: string
  revision: number
  created_at: number
  updated_at: number
}

export interface CreateAccountConfigInput {
  accountId: string
  bindingEpoch: string
  label: string
  enabled?: boolean
  allowPush?: boolean
  routing?: Partial<WeixinAccountRouting>
  inboundPlugins?: string[]
  now?: number
}

function parseStringList(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return [...new Set(parsed.filter((item): item is string => typeof item === 'string' && item.length > 0))]
  } catch {
    return []
  }
}

function parseRouting(raw: string): WeixinAccountRouting {
  try {
    return normalizeAccountRouting(JSON.parse(raw) as Partial<WeixinAccountRouting>)
  } catch {
    return defaultAccountRouting()
  }
}

function toConfig(row: AccountRow): WeixinAccountConfig {
  return {
    accountId: row.account_id,
    bindingEpoch: row.binding_epoch,
    label: row.label,
    enabled: row.enabled === 1,
    allowPush: row.allow_push === 1,
    routing: parseRouting(row.routing_json),
    inboundPlugins: parseStringList(row.inbound_plugins_json),
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export class AccountConfigStore {
  constructor(private readonly db: DatabaseSync) {
    this.ensureSchema()
  }

  private ensureSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS weixin_accounts (
        account_id TEXT PRIMARY KEY,
        binding_epoch TEXT NOT NULL,
        label TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        allow_push INTEGER NOT NULL DEFAULT 0,
        routing_json TEXT NOT NULL,
        inbound_plugins_json TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS weixin_accounts_epoch ON weixin_accounts(binding_epoch);
    `)
  }

  list(): WeixinAccountConfig[] {
    const rows = this.db.prepare(
      'SELECT * FROM weixin_accounts ORDER BY created_at ASC, account_id ASC',
    ).all() as unknown as AccountRow[]
    return rows.map(toConfig)
  }

  get(accountId: string): WeixinAccountConfig | undefined {
    const row = this.db.prepare('SELECT * FROM weixin_accounts WHERE account_id = ?').get(accountId) as AccountRow | undefined
    return row ? toConfig(row) : undefined
  }

  getByBindingEpoch(bindingEpoch: string): WeixinAccountConfig | undefined {
    const row = this.db.prepare('SELECT * FROM weixin_accounts WHERE binding_epoch = ?').get(bindingEpoch) as AccountRow | undefined
    return row ? toConfig(row) : undefined
  }

  create(input: CreateAccountConfigInput): WeixinAccountConfig {
    const now = input.now ?? Date.now()
    const label = sanitizeLabel(input.label, input.accountId)
    const routing = normalizeAccountRouting(input.routing)
    const inboundPlugins = [...new Set((input.inboundPlugins ?? []).filter(id => typeof id === 'string' && id.length > 0))]
    this.db.prepare(`
      INSERT INTO weixin_accounts (
        account_id, binding_epoch, label, enabled, allow_push,
        routing_json, inbound_plugins_json, revision, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(
      input.accountId,
      input.bindingEpoch,
      label,
      input.enabled === false ? 0 : 1,
      input.allowPush === true ? 1 : 0,
      JSON.stringify(routing),
      JSON.stringify(inboundPlugins),
      now,
      now,
    )
    return this.get(input.accountId)!
  }

  updateBindingEpoch(accountId: string, bindingEpoch: string, now = Date.now()): WeixinAccountConfig {
    const existing = this.get(accountId)
    if (!existing) throw new ChannelError('invalid_access', '未找到指定的微信账号。')
    this.db.prepare(
      'UPDATE weixin_accounts SET binding_epoch = ?, revision = revision + 1, updated_at = ? WHERE account_id = ?',
    ).run(bindingEpoch, now, accountId)
    return this.get(accountId)!
  }

  update(accountId: string, patch: WeixinAccountConfigUpdate, now = Date.now()): WeixinAccountConfig {
    const existing = this.get(accountId)
    if (!existing) throw new ChannelError('invalid_access', '未找到指定的微信账号。')
    if (existing.revision !== patch.expectedRevision) {
      throw new ChannelError('access_conflict', '该微信账号配置已被其他窗口更新，请刷新后重试。')
    }
    const label = patch.label !== undefined ? sanitizeLabel(patch.label, existing.accountId) : existing.label
    const enabled = patch.enabled !== undefined ? patch.enabled : existing.enabled
    const allowPush = patch.allowPush !== undefined ? patch.allowPush : existing.allowPush
    const routing = patch.routing !== undefined ? normalizeAccountRouting(patch.routing) : existing.routing
    if (routing.mode === 'inbox') {
      if (!routing.inboxTargetId) throw new ChannelError('invalid_access', '请选择一个插件收件箱。')
      routing.inboxGrantId = existing.routing.inboxTargetId === routing.inboxTargetId && existing.routing.inboxGrantId
        ? existing.routing.inboxGrantId : randomUUID()
    }
    if (routing.mode === 'pinned' && routing.allowPinnedSession && !routing.pinnedSessionId) {
      throw new ChannelError('invalid_access', '请选择要投递的目标 DSH 会话。')
    }
    const inboundPlugins = patch.inboundPlugins !== undefined
      ? [...new Set(patch.inboundPlugins.filter(id => typeof id === 'string' && id.length > 0))]
      : existing.inboundPlugins
    const result = this.db.prepare(`
      UPDATE weixin_accounts
      SET label = ?, enabled = ?, allow_push = ?, routing_json = ?, inbound_plugins_json = ?,
          revision = revision + 1, updated_at = ?
      WHERE account_id = ? AND revision = ?
    `).run(
      label,
      enabled ? 1 : 0,
      allowPush ? 1 : 0,
      JSON.stringify(routing),
      JSON.stringify(inboundPlugins),
      now,
      accountId,
      patch.expectedRevision,
    )
    if (result.changes !== 1) {
      throw new ChannelError('access_conflict', '该微信账号配置已被其他窗口更新，请刷新后重试。')
    }
    return this.get(accountId)!
  }

  delete(accountId: string): boolean {
    const result = this.db.prepare('DELETE FROM weixin_accounts WHERE account_id = ?').run(accountId)
    return result.changes > 0
  }

  countAccountsPinnedTo(sessionId: string): number {
    return this.list().filter(item =>
      item.enabled
      && item.routing.mode === 'pinned'
      && item.routing.allowPinnedSession
      && item.routing.pinnedSessionId === sessionId,
    ).length
  }
}

function sanitizeLabel(label: string, fallback: string): string {
  const trimmed = label.trim().slice(0, 64)
  return trimmed || fallback.slice(0, 24)
}
