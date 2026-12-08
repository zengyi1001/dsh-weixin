import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import type { CredentialKey } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-llm'
import { createHash, randomUUID } from 'node:crypto'
import type { Auth } from './ilink.js'

const SETTINGS_KEY = 'dsh-weixin/channel-settings' as CredentialKey
const ROLE_SETTINGS_KEY = 'dsh-weixin/role-settings' as CredentialKey
const ROLE_SELECTION_KEY = 'dsh-weixin/role-selection' as CredentialKey
export const MAX_PROMPT_LENGTH = 8_000
export const DEFAULT_ROLE_ID = 'default'
export const ROLE_TOOL_IDS = ['weather', 'web-search'] as const
export type RoleToolId = typeof ROLE_TOOL_IDS[number]

export interface WeixinSettings {
  readonly prompt: string
  readonly model: Readonly<ModelSelection> | null
}

export interface WeixinRole extends WeixinSettings {
  readonly id: string
  readonly name: string
  readonly tools?: readonly RoleToolId[]
}

interface ModelOption {
  provider: string
  providerLabel: string
  model: string
  label: string
  reasoningEfforts: { id: string; label: string }[]
}

export interface SettingsPage {
  settings: WeixinSettings
  defaultModel: ModelSelection
  models: ModelOption[]
}

export class SettingsError extends Error {
  constructor(message: string, readonly code = 'invalid') {
    super(message)
  }
}

export function roleNameKey(name: string): string {
  return name.normalize('NFKC').trim().toLowerCase()
}

function selectionRecordKey(auth: Auth): string {
  return createHash('sha256').update(auth.botId || auth.token).digest('hex')
}

export async function readRoleSelection(ctx: Context, auth: Auth, sender: string): Promise<string> {
  const record = await ctx.credentials.readRecord(ROLE_SELECTION_KEY)
  const accounts = asRecord(record?.kind === 'grant' ? record.payload : undefined)
  const selection = asRecord(accounts[selectionRecordKey(auth)])
  const key = createHash('sha256').update(sender).digest('hex')
  const roleId = selection[key]
  return typeof roleId === 'string' ? roleId : DEFAULT_ROLE_ID
}

export async function writeRoleSelection(ctx: Context, auth: Auth, sender: string, roleId: string): Promise<void> {
  const accountKey = selectionRecordKey(auth)
  const senderKey = createHash('sha256').update(sender).digest('hex')
  await ctx.credentials.modifyRecord(ROLE_SELECTION_KEY, async current => {
    const accounts = asRecord(current?.kind === 'grant' ? current.payload : undefined)
    const senders = asRecord(accounts[accountKey])
    return { kind: 'grant', payload: { ...accounts, [accountKey]: { ...senders, [senderKey]: roleId } } }
  })
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export class WeixinSettingsStore {
  private rolesValue: WeixinRole[] = [defaultRole()]
  private saving: Promise<unknown> = Promise.resolve()

  constructor(private readonly ctx: Context) {}

  get roles(): readonly WeixinRole[] { return this.rolesValue }
  role(id: string): WeixinRole | undefined { return this.rolesValue.find(role => role.id === id) }

  async load(): Promise<void> {
    const record = await this.ctx.credentials.readRecord(ROLE_SETTINGS_KEY)
    try {
      if (record?.kind === 'grant') {
        this.rolesValue = parseRoles(record.payload)
        return
      }
      const legacy = await this.ctx.credentials.readRecord(SETTINGS_KEY)
      if (legacy?.kind === 'grant') this.rolesValue = [{ ...defaultRole(), ...parseSettings(legacy.payload) }]
    } catch (error) {
      if (!(error instanceof SettingsError)) throw error
      this.ctx.logger.warn('dsh-weixin: saved role settings are invalid; using defaults')
      this.rolesValue = [defaultRole()]
    }
  }

  async page(signal: AbortSignal): Promise<SettingsPage> {
    const { llm } = this.ctx
    const providers = await Promise.allSettled(llm.listProviders().map(async provider => {
      const models = await llm.listModels(provider.id)
      return Promise.allSettled(models.map(async (model): Promise<ModelOption> => {
        const info = await llm.resolveModelInfo(provider.id, model.id, signal)
        return {
          provider: provider.id, providerLabel: provider.name, model: model.id, label: model.name,
          reasoningEfforts: info.reasoning?.efforts.map(effort => ({ id: effort.id, label: effort.name })) ?? [],
        }
      }))
    }))
    signal.throwIfAborted()
    const models = providers.flatMap(provider => provider.status === 'fulfilled'
      ? provider.value.flatMap(model => model.status === 'fulfilled' ? [model.value] : [])
      : [])
    const { prompt, model } = this.role(DEFAULT_ROLE_ID)!
    return { settings: { prompt, model }, defaultModel: this.ctx.agentDefaultModel.currentSelection(), models }
  }

  save(payload: unknown, signal: AbortSignal): Promise<WeixinRole> {
    const input = asRecord(payload)
    const legacy = input.id === undefined && input.name === undefined
    const parsed = parseSettings(payload)
    const tools = parseRoleTools(input.tools)
    const saving = this.saving.then(async () => {
      signal.throwIfAborted()
      const creating = !legacy && input.id === undefined
      const id = legacy ? DEFAULT_ROLE_ID : creating ? randomUUID() : input.id
      if (typeof id !== 'string') throw new SettingsError('指定的角色不存在。', 'role-missing')
      const existing = this.role(id)
      if (!creating && !existing) throw new SettingsError('指定的角色不存在。', 'role-missing')
      const name = legacy ? existing!.name : validateName(input.name)
      let next: WeixinRole = { id, name, ...parsed }
      if (next.model && !sameModel(next.model, existing?.model ?? null)) await this.validateModel(next.model, signal)
      signal.throwIfAborted()
      let persisted = this.rolesValue
      await this.ctx.credentials.modifyRecord(ROLE_SETTINGS_KEY, async current => {
        const latest = current?.kind === 'grant' ? parseRoles(current.payload) : this.rolesValue
        const currentRole = latest.find(role => role.id === id)
        if (!creating && !currentRole) throw new SettingsError('指定的角色不存在。', 'role-missing')
        const selectedTools = tools ?? currentRole?.tools
        if (selectedTools?.length) next = { ...next, tools: selectedTools }
        persisted = creating ? [...latest, next] : latest.map(role => role.id === id ? next : role)
        ensureUniqueNames(persisted)
        return { kind: 'grant', payload: { roles: persisted } }
      })
      this.rolesValue = persisted
      return next
    })
    this.saving = saving.catch(() => {})
    return saving
  }

  private async validateModel(selection: Readonly<ModelSelection>, signal: AbortSignal): Promise<void> {
    const { llm } = this.ctx
    const { provider, model, reasoningEffort } = selection
    try {
      if (!llm.listProviders().some(item => item.id === provider)
        || !(await llm.listModels(provider)).some(item => item.id === model)) {
        throw new SettingsError('所选模型不可用，请在 DSH 中配置后重试。', 'model-unavailable')
      }
      if (reasoningEffort !== undefined) {
        const info = await llm.resolveModelInfo(provider, model, signal)
        if (!info.reasoning?.efforts.some(effort => effort.id === reasoningEffort)) {
          throw new SettingsError('所选模型不支持这个推理强度。', 'reasoning-unavailable')
        }
      }
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof SettingsError) throw error
      throw new SettingsError('暂时无法验证所选模型，请稍后重试。', 'model-check')
    }
  }
}

function validateName(value: unknown): string {
  if (typeof value !== 'string') throw new SettingsError('请填写角色名称。', 'name-invalid')
  const name = value.normalize('NFKC').trim()
  if (!name || name.length > 32 || /[\p{Cc}\p{Cf}]/u.test(name)) {
    throw new SettingsError('角色名称须为 1 到 32 个字符，且不能包含控制字符。', 'name-invalid')
  }
  return name
}

function ensureUniqueNames(roles: readonly WeixinRole[]): void {
  const keys = new Set<string>()
  for (const role of roles) {
    const key = roleNameKey(role.name)
    if (keys.has(key)) throw new SettingsError('角色名称不能重复。', 'name-taken')
    keys.add(key)
  }
}

function defaultRole(): WeixinRole {
  return { id: DEFAULT_ROLE_ID, name: '默认', prompt: '', model: null }
}

function parseRoles(payload: unknown): WeixinRole[] {
  const { roles } = asRecord(payload)
  if (!Array.isArray(roles)) throw new SettingsError('角色设置格式无效。')
  const parsed = roles.map(parseRole)
  if (!parsed.some(role => role.id === DEFAULT_ROLE_ID) || new Set(parsed.map(role => role.id)).size !== parsed.length) {
    throw new SettingsError('角色设置格式无效。')
  }
  ensureUniqueNames(parsed)
  return parsed
}

function parseRole(value: unknown): WeixinRole {
  if (!value || typeof value !== 'object') throw new SettingsError('角色设置格式无效。')
  const item = value as Record<string, unknown>
  if (typeof item.id !== 'string' || !item.id || (item.id !== DEFAULT_ROLE_ID && !/^[\da-f-]{36}$/iu.test(item.id))) throw new SettingsError('角色设置格式无效。')
  const tools = parseRoleTools(item.tools)
  return { id: item.id, name: validateName(item.name), ...parseSettings(item), ...(tools?.length ? { tools } : {}) }
}

function parseRoleTools(value: unknown): RoleToolId[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > ROLE_TOOL_IDS.length
    || value.some(tool => !ROLE_TOOL_IDS.some(id => id === tool))) {
    throw new SettingsError('请选择受支持的角色工具。', 'role-tools-invalid')
  }
  return ROLE_TOOL_IDS.filter(id => value.includes(id))
}

function parseSettings(payload: unknown): WeixinSettings {
  if (!payload || typeof payload !== 'object') throw new SettingsError('微信 ClawBot 设置格式无效。')
  const { prompt, model } = payload as { prompt?: unknown; model?: unknown }
  if (typeof prompt !== 'string' || prompt.length > MAX_PROMPT_LENGTH) throw new SettingsError('系统提示词最多 8000 个字符。')
  if (model === null) return { prompt, model: null }
  if (!model || typeof model !== 'object') throw new SettingsError('请选择有效的模型。')
  const { provider, model: modelId, reasoningEffort } = model as Record<string, unknown>
  if (!isModelId(provider) || !isModelId(modelId) || (reasoningEffort !== undefined && !isModelId(reasoningEffort))) throw new SettingsError('请选择有效的模型和推理强度。')
  const selection: ModelSelection = { provider, model: modelId }
  if (reasoningEffort !== undefined) selection.reasoningEffort = reasoningEffort as ModelSelection['reasoningEffort']
  return { prompt, model: selection }
}

export function parsePolishInput(payload: unknown): { name: string; prompt: string; model: Readonly<ModelSelection> | null } {
  const input = asRecord(payload)
  if (typeof input.name !== 'string') throw new SettingsError('润色请求格式无效。', 'polish-failed')
  const name = input.name.normalize('NFKC').trim()
  if (name.length > 32 || /[\p{Cc}\p{Cf}]/u.test(name)) {
    throw new SettingsError('角色名称最多 32 个字符，且不能包含控制字符。', 'name-invalid')
  }
  const settings = parseSettings(input)
  return { name, prompt: settings.prompt, model: settings.model }
}

function isModelId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value
}

function sameModel(left: Readonly<ModelSelection>, right: Readonly<ModelSelection> | null): boolean {
  return right !== null
    && left.provider === right.provider && left.model === right.model && left.reasoningEffort === right.reasoningEffort
}
