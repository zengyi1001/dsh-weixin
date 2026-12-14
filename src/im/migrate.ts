import type { Context } from '@deepseek-ai/cordis'
import type { CredentialKey } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-im-connector'
import { existsSync } from 'node:fs'
import { readFile, rename } from 'node:fs/promises'
import { join, isAbsolute } from 'node:path'
import { registration } from './platform.js'
import type { Auth } from '../ilink.js'

// Import only when the profile owner has explicitly selected a dispatcher for the legacy accounts.
export async function importAccounts(ctx: Context, profile: string) {
  const dir = join(profile, 'dsh-weixin')
  const request = join(dir, 'import-im.json')
  if (!existsSync(request)) return
  const { agentPreset, provider, model, cwd } = JSON.parse(await readFile(request, 'utf8'))
  if (![agentPreset, provider, model, cwd].every(v => typeof v === 'string' && v.trim()) || !isAbsolute(cwd)) {
    throw new Error('微信导入需要指定 Agent、模型和工作目录。')
  }
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(join(dir, 'channel.sqlite'), { readOnly: true })
  const rows = (() => {
    try {
      return db.prepare('SELECT account_id, label, enabled, binding_epoch FROM weixin_accounts').all()
    } finally { db.close() }
  })()
  for (const row of rows) {
    const record = await ctx.credentials.readRecord(('dsh-weixin/account-auth-' + row.account_id) as CredentialKey)
    const auth = record?.kind === 'grant' ? record.payload as Auth & { bindingEpoch: string; cursor?: string } : undefined
    if (!auth || auth.bindingEpoch !== row.binding_epoch) throw new Error('旧微信绑定已失效，请重新扫码。')
    const input = registration(auth)
    if (ctx.imConnector.list().some(bot => bot.platform === 'weixin' && bot.appId === input.appId)) continue
    await ctx.imConnector.create({
      ...input, platform: 'weixin', label: String(row.label), enabled: row.enabled === 1,
      access: { chats: [], users: [input.owner], writable: true, dispatch: { agentPreset, provider, model, cwd } },
    })
  }
  await rename(request, request + '.done')
}
