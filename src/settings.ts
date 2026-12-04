import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import type { CredentialKey } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-llm'

const SETTINGS_KEY = 'dsh-weixin/channel-settings' as CredentialKey
const MAX_PROMPT_LENGTH = 8_000

export interface WeixinSettings {
  readonly prompt: string
  readonly model: Readonly<ModelSelection> | null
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

export class SettingsError extends Error {}

export class WeixinSettingsStore {
  private settings: WeixinSettings = { prompt: '', model: null }
  private saving: Promise<unknown> = Promise.resolve()

  constructor(private readonly ctx: Context) {}

  get current(): WeixinSettings {
    return this.settings
  }

  async load(): Promise<void> {
    const record = await this.ctx.credentials.readRecord(SETTINGS_KEY)
    if (record?.kind !== 'grant') return
    try {
      this.settings = parseSettings(record.payload)
    } catch (error) {
      if (!(error instanceof SettingsError)) throw error
      this.ctx.logger.warn('dsh-weixin: saved channel settings are invalid; using defaults')
    }
  }

  async page(signal: AbortSignal): Promise<SettingsPage> {
    const { llm } = this.ctx
    const providers = await Promise.allSettled(llm.listProviders().map(async provider => {
      const models = await llm.listModels(provider.id)
      return Promise.allSettled(models.map(async (model): Promise<ModelOption> => {
        const info = await llm.resolveModelInfo(provider.id, model.id, signal)
        return {
          provider: provider.id,
          providerLabel: provider.name,
          model: model.id,
          label: model.name,
          reasoningEfforts: info.reasoning?.efforts.map(effort => ({ id: effort.id, label: effort.name })) ?? [],
        }
      }))
    }))
    signal.throwIfAborted()
    const models = providers.flatMap(provider => provider.status === 'fulfilled'
      ? provider.value.flatMap(model => model.status === 'fulfilled' ? [model.value] : [])
      : [])
    return { settings: this.current, defaultModel: this.ctx.agentDefaultModel.currentSelection(), models }
  }

  save(payload: unknown, signal: AbortSignal): Promise<WeixinSettings> {
    const next = parseSettings(payload)
    const saving = this.saving.then(async () => {
      signal.throwIfAborted()
      if (next.model && !sameModel(next.model, this.settings.model)) await this.validateModel(next.model, signal)
      signal.throwIfAborted()
      await this.ctx.credentials.modifyRecord(SETTINGS_KEY, async () => ({ kind: 'grant', payload: next }))
      this.settings = next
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
        throw new SettingsError('所选模型不可用，请在 DSH 中配置后重试。')
      }
      if (reasoningEffort !== undefined) {
        const info = await llm.resolveModelInfo(provider, model, signal)
        if (!info.reasoning?.efforts.some(effort => effort.id === reasoningEffort)) {
          throw new SettingsError('所选模型不支持这个推理强度。')
        }
      }
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof SettingsError) throw error
      throw new SettingsError('暂时无法验证所选模型，请稍后重试。')
    }
  }
}

function parseSettings(payload: unknown): WeixinSettings {
  if (!payload || typeof payload !== 'object') throw new SettingsError('微信 ClawBot 设置格式无效。')
  const { prompt, model } = payload as { prompt?: unknown; model?: unknown }
  if (typeof prompt !== 'string' || prompt.length > MAX_PROMPT_LENGTH) {
    throw new SettingsError('系统提示词最多 8000 个字符。')
  }
  if (model === null) return { prompt, model: null }
  if (!model || typeof model !== 'object') throw new SettingsError('请选择有效的模型。')
  const { provider, model: modelId, reasoningEffort } = model as Record<string, unknown>
  if (!isModelId(provider) || !isModelId(modelId) || (reasoningEffort !== undefined && !isModelId(reasoningEffort))) {
    throw new SettingsError('请选择有效的模型和推理强度。')
  }
  const selection: ModelSelection = { provider, model: modelId }
  if (reasoningEffort !== undefined) selection.reasoningEffort = reasoningEffort as ModelSelection['reasoningEffort']
  return { prompt, model: selection }
}

function isModelId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value
}

function sameModel(left: Readonly<ModelSelection>, right: Readonly<ModelSelection> | null): boolean {
  return right !== null
    && left.provider === right.provider && left.model === right.model && left.reasoningEffort === right.reasoningEffort
}
