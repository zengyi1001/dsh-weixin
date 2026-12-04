import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { useEffect, useId, useRef, useState } from 'react'
import type {} from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

const NS = 'weixin'
const PANEL_ID = 'weixin' as MainPanelId
const REFRESH_INTERVAL_MS = 2_000
const VALID_STATES = new Set([
  'disconnected', 'starting', 'waiting', 'scanned', 'need-verification', 'connected', 'error',
])

/** Safe status fields returned by the local DSH Host. */
interface WeixinStatus {
  state: 'disconnected' | 'starting' | 'waiting' | 'scanned' | 'need-verification' | 'connected' | 'error'
  qr?: string
  error?: string
  botId?: string
  hasCredential?: boolean
}

/** Services injected into the Weixin connection page. */
interface WeixinPageInjected {
  connection: ConnectionHandle
}

interface WeixinModel {
  provider: string
  providerLabel: string
  model: string
  label: string
  reasoningEfforts: Array<{ id: string; label: string }>
}

interface WeixinModelSelection {
  provider: string
  model: string
  reasoningEffort?: string
}

interface WeixinSettings {
  prompt: string
  model: WeixinModelSelection | null
}

const MAX_PROMPT_LENGTH = 8_000

type WeixinLocaleKey =
  | 'title' | 'connectTitle' | 'connectedTitle' | 'status'
  | 'disconnected' | 'starting' | 'waiting' | 'scanned' | 'needVerification' | 'connected' | 'error'
  | 'cancel' | 'verify' | 'disconnect' | 'disconnectPrompt'
  | 'disconnectConfirm' | 'disconnectCancel' | 'verifyHint' | 'botId'
  | 'requestFailed' | 'qrAlt' | 'qrMissing' | 'scanHint' | 'working'
  | 'statusChecking' | 'refreshQr'
  | 'settingsTitle' | 'settingsDescription' | 'promptLabel' | 'promptHint' | 'promptCount'
  | 'modelLabel' | 'followDefaultModel' | 'defaultModel' | 'noModels' | 'reasoningLabel' | 'providerDefault'
  | 'saveSettings' | 'settingsLoading' | 'settingsSaving' | 'settingsSaved' | 'settingsFailed'
  | 'promptTooLong' | 'retrySettings' | 'savedRouteUnavailable' | 'savedReasoningUnavailable'

const en: Record<WeixinLocaleKey, string> = {
  title: 'Weixin ClawBot',
  connectTitle: 'Scan to connect Weixin ClawBot',
  connectedTitle: 'Weixin ClawBot',
  status: 'Status',
  disconnected: 'Not connected',
  starting: 'Preparing QR code…',
  waiting: 'Waiting for QR scan',
  scanned: 'Scanned; waiting for confirmation',
  needVerification: 'Enter verification code',
  connected: 'Connected',
  error: 'Connection error',
  refreshQr: 'Refresh QR code',
  statusChecking: 'Checking connection…',
  cancel: 'Cancel scan',
  verify: 'Confirm',
  disconnect: 'Unlink account',
  disconnectPrompt: 'Unlink this Weixin account from DSH?',
  disconnectConfirm: 'Confirm unlink',
  disconnectCancel: 'Keep account connected',
  verifyHint: 'Enter the numbers shown in Weixin on your phone.',
  botId: 'Bot ID',
  requestFailed: 'The local DSH service could not be reached. Try again shortly.',
  qrAlt: 'Weixin login QR code',
  qrMissing: 'The QR code is not available yet.',
  scanHint: 'Scan this code with Weixin on your phone.',
  working: 'Please wait…',
  settingsTitle: 'Prompt and model',
  settingsDescription: 'These settings apply to the next Weixin turn, including ongoing conversations.',
  promptLabel: 'System prompt',
  promptHint: 'Optional instructions for the Weixin assistant',
  promptCount: '{count} / 8000',
  modelLabel: 'Model',
  followDefaultModel: 'Follow DSH default',
  defaultModel: 'DSH default: {model}',
  noModels: 'Add a model in DSH Settings to select it here.',
  reasoningLabel: 'Reasoning effort',
  providerDefault: 'Provider default',
  saveSettings: 'Save settings',
  settingsLoading: 'Loading settings…',
  settingsSaving: 'Saving…',
  settingsSaved: 'Settings saved.',
  settingsFailed: 'Could not load or save settings. Try again shortly.',
  promptTooLong: 'Prompt must be 8,000 characters or fewer.',
  retrySettings: 'Retry loading settings',
  savedRouteUnavailable: 'saved route unavailable',
  savedReasoningUnavailable: 'saved value unavailable',
}

const zh: Record<WeixinLocaleKey, string> = {
  title: '微信 ClawBot',
  connectTitle: '扫码绑定 微信 ClawBot',
  connectedTitle: '微信 ClawBot',
  status: '连接状态',
  disconnected: '未绑定',
  starting: '正在准备二维码…',
  waiting: '等待扫码',
  scanned: '已扫码，等待确认',
  needVerification: '请输入验证码',
  connected: '已绑定',
  error: '连接出错',
  refreshQr: '刷新二维码',
  statusChecking: '正在检查绑定状态…',
  cancel: '取消扫码',
  verify: '确认',
  disconnect: '解除绑定',
  disconnectPrompt: '确定要解除此微信账号与 DSH 的绑定吗？',
  disconnectConfirm: '确认解除绑定',
  disconnectCancel: '保留当前绑定',
  verifyHint: '输入手机微信显示的数字',
  botId: '机器人 ID',
  requestFailed: '无法连接本机 DSH 服务，请稍后重试。',
  qrAlt: '微信登录二维码',
  qrMissing: '二维码暂不可用。',
  scanHint: '请使用手机微信扫一扫。',
  working: '正在处理…',
  settingsTitle: '提示词与模型',
  settingsDescription: '设置会应用于微信的下一轮对话，包括已有会话。',
  promptLabel: '系统提示词',
  promptHint: '为微信助手设置可选指令',
  promptCount: '{count} / 8000',
  modelLabel: '模型',
  followDefaultModel: '跟随 DSH 默认模型',
  defaultModel: 'DSH 默认：{model}',
  noModels: '在 DSH 设置中添加可用模型后，就可以在这里选择。',
  reasoningLabel: '推理强度',
  providerDefault: '跟随模型默认设置',
  saveSettings: '保存设置',
  settingsLoading: '正在加载设置…',
  settingsSaving: '正在保存…',
  settingsSaved: '设置已保存。',
  settingsFailed: '无法加载或保存设置，请稍后重试。',
  promptTooLong: '提示词不能超过 8000 个字符。',
  retrySettings: '重新加载设置',
  savedRouteUnavailable: '已保存的路由当前不可用',
  savedReasoningUnavailable: '已保存的选项当前不可用',
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Weixin account connection page. */
    weixin: WeixinLocaleKey
  }
}

/** Required Client services. */
export const inject = ['slots', 'connection', 'locale']

/** Register the Weixin page and its sidebar launcher. */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'dsh-weixin: page locale')
  const t = ctx.locale.bind(NS)
  const connection = ctx.get('connection') as ConnectionHandle

  ctx.inject(['layout'], (pageCtx) => {
    const pageSlots = pageCtx.slots
    if (pageSlots === undefined) return
    const stopMain = pageSlots.inject('main', () => pageSlots.register({
      name: 'main',
      key: PANEL_ID,
      inject: () => ({ connection }),
      locale: NS,
    }, WeixinPanel))
    const stopSidebar = pageSlots.inject('sidebar.panellist', () => pageSlots.register({
      name: 'sidebar.panellist',
      id: PANEL_ID,
      order: 40,
      label: () => t('title'),
      locale: NS,
    }, WeixinSidebarIcon))
    return () => {
      stopSidebar()
      stopMain()
    }
  })
}

/** Render a small Weixin mark in the global panel list. */
function WeixinSidebarIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 3.5c-4.7 0-8.5 3.1-8.5 7 0 2.2 1.3 4.2 3.4 5.4l-.8 3.1 3.5-1.8c.8.2 1.6.3 2.4.3 4.7 0 8.5-3.1 8.5-7s-3.8-7-8.5-7Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <circle cx="9" cy="10.5" r=".9" fill="currentColor" />
      <circle cx="15" cy="10.5" r=".9" fill="currentColor" />
    </svg>
  )
}

type WeixinPageProps = PropsRuntime<'main'> & PropsLocale<typeof NS> & InjectFace<WeixinPageInjected>

/** Show either the QR binding flow or the minimal bound-account details. */
function WeixinPanel({ t, connection }: WeixinPageProps) {
  const titleId = useId()
  const titleRef = useRef<HTMLHeadingElement | null>(null)
  const [status, setStatus] = useState<WeixinStatus>({ state: 'disconnected' })
  const [statusLoaded, setStatusLoaded] = useState(false)
  const bound = statusLoaded && (status.state === 'connected' || status.hasCredential === true)
  const [verificationCode, setVerificationCode] = useState('')
  const [pending, setPending] = useState<string | null>(null)
  const [requestError, setRequestError] = useState<string | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false)
  const [settings, setSettings] = useState<WeixinSettings>({ prompt: '', model: null })
  const [defaultModel, setDefaultModel] = useState<WeixinModelSelection | null>(null)
  const [models, setModels] = useState<WeixinModel[]>([])
  const [settingsLoaded, setSettingsLoaded] = useState(false)
  const [settingsPending, setSettingsPending] = useState(false)
  const [settingsError, setSettingsError] = useState<string | null>(null)
  const [settingsNotice, setSettingsNotice] = useState<string | null>(null)
  const [settingsRetry, setSettingsRetry] = useState(0)
  const controller = useRef<AbortController | null>(null)
  const refreshRef = useRef<(() => Promise<void>) | null>(null)
  const mutationGeneration = useRef(0)
  const pendingRef = useRef(false)
  const statusLoadedRef = useRef(false)
  const autoStartAttemptedRef = useRef(false)
  const previousConfirmRef = useRef(false)
  const disconnectButtonRef = useRef<HTMLButtonElement | null>(null)
  const confirmButtonRef = useRef<HTMLButtonElement | null>(null)
  const startAfterUnlinkRef = useRef(false)

  useEffect(() => {
    if (!bound) {
      setSettingsLoaded(false)
      return
    }
    const activeController = controller.current
    if (activeController === null) return
    let mounted = true
    setSettingsLoaded(false)
    setSettingsError(null)
    void connection.rpc.call('/api', 'dsh-weixin/settings', {}, activeController.signal).then((result) => {
      if (!mounted || activeController.signal.aborted) return
      if (!result.ok) {
        setSettingsError(safeRpcError(result.error?.message, t('settingsFailed')))
        return
      }
      const parsed = parseSettings(result.value)
      if (parsed === undefined) {
        setSettingsError(t('settingsFailed'))
        return
      }
      setSettings(parsed.settings)
      setDefaultModel(parsed.defaultModel)
      setModels(parsed.models)
      setSettingsLoaded(true)
    }).catch(() => {
      if (mounted && !activeController.signal.aborted) setSettingsError(t('settingsFailed'))
    })
    return () => { mounted = false }
  }, [bound, connection, settingsRetry, t])

  useEffect(() => {
    const abort = new AbortController()
    controller.current = abort
    statusLoadedRef.current = false
    setStatusLoaded(false)
    pendingRef.current = false
    setPending(null)
    let timer: ReturnType<typeof setTimeout> | undefined
    let mounted = true
    let refreshing = false

    const refresh = async (): Promise<void> => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      if (!mounted || refreshing || abort.signal.aborted) return
      refreshing = true
      const generation = mutationGeneration.current
      try {
        const result = await connection.rpc.call('/api', 'dsh-weixin/status', {}, abort.signal)
        if (!mounted || abort.signal.aborted) return
        if (!result.ok) {
          if (generation === mutationGeneration.current) setStatusError(t('requestFailed'))
          return
        }
        const next = parseStatus(result.value)
        if (next === undefined) {
          if (generation === mutationGeneration.current) setStatusError(t('requestFailed'))
          return
        }
        if (generation !== mutationGeneration.current) return
        setStatus(next)
        if (!statusLoadedRef.current) {
          statusLoadedRef.current = true
          setStatusLoaded(true)
          if ((next.state === 'waiting' || next.state === 'disconnected' || (next.state === 'error' && !next.hasCredential))
            && !next.hasCredential && !autoStartAttemptedRef.current) {
            autoStartAttemptedRef.current = true
            void call('start', { refresh: true })
          }
        }
        setStatusError(null)
      } catch {
        if (mounted && !abort.signal.aborted) setStatusError(t('requestFailed'))
      } finally {
        refreshing = false
        if (mounted && !abort.signal.aborted) timer = setTimeout(() => { void refresh() }, REFRESH_INTERVAL_MS)
      }
    }

    refreshRef.current = refresh
    void refresh()
    return () => {
      mounted = false
      if (timer !== undefined) clearTimeout(timer)
      refreshRef.current = null
      if (controller.current === abort) {
        controller.current = null
        pendingRef.current = false
        setPending(null)
      }
      abort.abort()
    }
  }, [connection, t])

  useEffect(() => {
    if (previousConfirmRef.current !== confirmingDisconnect) {
      (confirmingDisconnect ? confirmButtonRef : disconnectButtonRef).current?.focus()
      previousConfirmRef.current = confirmingDisconnect
    }
  }, [confirmingDisconnect])

  useEffect(() => {
    if (!bound && status.state === 'disconnected' && pending === null && startAfterUnlinkRef.current) {
      startAfterUnlinkRef.current = false
      autoStartAttemptedRef.current = true
      requestAnimationFrame(() => titleRef.current?.focus())
      void call('start')
    }
  }, [bound, pending, status.state])

  const call = async (method: 'start' | 'verify' | 'cancel' | 'disconnect', body: object = {}): Promise<void> => {
    const activeController = controller.current
    if (pendingRef.current || activeController === null) return
    pendingRef.current = true
    mutationGeneration.current += 1
    setPending(method === 'start' && (body as { refresh?: unknown }).refresh === true ? 'refresh' : method)
    setRequestError(null)
    try {
      const result = await connection.rpc.call('/api', `dsh-weixin/${method}`, body, activeController.signal)
      if (activeController.signal.aborted) return
      if (!result.ok) {
        setRequestError(safeRpcError(result.error?.message, t('requestFailed')))
      } else {
        const next = parseStatus(result.value)
        if (next !== undefined) setStatus(next)
        else setRequestError(t('requestFailed'))
        if (method === 'verify') setVerificationCode('')
        if (method === 'disconnect' && next?.state === 'disconnected') {
          startAfterUnlinkRef.current = true
          setConfirmingDisconnect(false)
        }
      }
      await refreshRef.current?.()
    } catch {
      if (!activeController.signal.aborted) setRequestError(t('requestFailed'))
    } finally {
      if (controller.current === activeController) {
        pendingRef.current = false
        setPending(null)
      }
    }
  }

  const refreshQr = async (): Promise<void> => {
    await call('start', { refresh: true })
  }

  const saveSettings = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (settingsPending || settings.prompt.length > MAX_PROMPT_LENGTH) {
      if (settings.prompt.length > MAX_PROMPT_LENGTH) setSettingsError(t('promptTooLong'))
      return
    }
    const activeController = controller.current
    if (activeController === null) return
    setSettingsPending(true)
    setSettingsError(null)
    setSettingsNotice(null)
    const model = settings.model === null ? null : { ...settings.model }
    try {
      const result = await connection.rpc.call('/api', 'dsh-weixin/settings-save', { prompt: settings.prompt, model }, activeController.signal)
      if (!activeController.signal.aborted) {
        if (!result.ok) setSettingsError(safeRpcError(result.error?.message, t('settingsFailed')))
        else {
          const saved = parseSavedSettings(result.value)
          if (saved === undefined) setSettingsError(t('settingsFailed'))
          else {
            setSettings(saved)
            setSettingsNotice(t('settingsSaved'))
          }
        }
      }
    } catch {
      if (!activeController.signal.aborted) setSettingsError(t('settingsFailed'))
    } finally {
      if (!activeController.signal.aborted) setSettingsPending(false)
    }
  }

  const visibleState = !statusLoaded || pending === 'start' || pending === 'refresh' ? 'starting' : status.state
  const statusLabel = statusLoaded ? t(visibleState === 'need-verification' ? 'needVerification' : visibleState) : t('statusChecking')
  const activeLogin = ['starting', 'waiting', 'scanned', 'need-verification'].includes(visibleState)
  const qr = safeQrDataUrl(status.qr)
  const title = bound ? t('connectedTitle') : t('connectTitle')
  const selectedModel = models.find((item) => modelKey(item) === modelKey(settings.model))

  return (
    <div className="dsh-weixin-panel" style={{ height: '100%', overflowY: 'auto', boxSizing: 'border-box', padding: 'calc(var(--dsh-frame-leading-clearance, 0px) + 64px) clamp(16px, 4vw, 32px) 32px' }}>
      <style>{`
        .dsh-weixin-panel,
        .dsh-weixin-panel * { box-sizing: border-box; }
        .dsh-weixin-panel .dsh-weixin-page {
          width: 100%;
          max-width: 400px;
          margin: 0 auto;
          color: var(--dsw-alias-label-primary, #1f2329);
          font-family: var(--dsw-font-family);
          font-size: 14px;
          line-height: 1.6;
          overflow-wrap: anywhere;
        }
        .dsh-weixin-panel .dsh-weixin-page h1 {
          margin: 0 0 10px;
          font-size: 24px;
          line-height: 1.4;
          font-weight: 600;
          text-wrap: balance;
        }
        .dsh-weixin-panel .dsh-weixin-hint,
        .dsh-weixin-panel .dsh-weixin-error { color: var(--dsw-alias-label-secondary, #666); }
        .dsh-weixin-panel .dsh-weixin-status { margin: 0; text-align: center; }
        .dsh-weixin-panel .dsh-weixin-error { margin: 12px 0; }
        .dsh-weixin-panel .dsh-weixin-qr {
          display: grid;
          justify-items: center;
          gap: 12px;
          width: 100%;
          margin: 4px 0 8px;
          text-align: center;
        }
        .dsh-weixin-panel .dsh-weixin-qr-frame {
          display: grid;
          place-items: center;
          width: min(232px, 100%);
          aspect-ratio: 1;
          padding: 8px;
          border: 1px solid var(--dsw-alias-border-l2, #e5e7eb);
          border-radius: 16px;
          background: #fff;
        }
        .dsh-weixin-panel .dsh-weixin-qr img {
          display: block;
          width: 220px;
          max-width: 100%;
          height: auto;
        }
        .dsh-weixin-panel .dsh-weixin-hint { margin: 0; font-size: 13px; }
        .dsh-weixin-panel .dsh-weixin-bind-flow {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 14px;
        }
        .dsh-weixin-panel .dsh-weixin-actions { display: flex; justify-content: center; width: 100%; }
        .dsh-weixin-panel .dsh-weixin-bind-flow h1 { text-align: center; }
        .dsh-weixin-panel .dsh-weixin-bind-flow .dsh-weixin-error { margin: 0; text-align: center; }
        .dsh-weixin-panel .dsh-weixin-verify {
          width: 100%;
          max-width: 320px;
          margin: 0;
          text-align: center;
        }
        .dsh-weixin-panel .dsh-weixin-verify-controls {
          display: grid;
          grid-template-columns: minmax(0, 1fr) auto;
          gap: 8px;
        }
        .dsh-weixin-panel .dsh-weixin-account-card {
          overflow: hidden;
          border: 0;
          border-radius: 0;
          background: transparent;
        }
        .dsh-weixin-panel .dsh-weixin-account-row {
          display: flex;
          align-items: center;
          gap: 10px;
          min-width: 0;
          padding: 16px 0;
          border-top: 1px solid var(--dsw-alias-border-l2);
        }
        .dsh-weixin-panel .dsh-weixin-account-status { font-weight: 600; }
        .dsh-weixin-panel .dsh-weixin-status-dot {
          flex: none;
          width: 8px;
          height: 8px;
          border-radius: 50%;
          background: var(--dsw-alias-state-success-primary, #22c55e);
        }
        .dsh-weixin-panel .dsh-weixin-status-dot-error { background: var(--dsw-alias-state-error-primary, #ef4444); }
        .dsh-weixin-panel .dsh-weixin-account-label { color: var(--dsw-alias-label-secondary, #666); }
        .dsh-weixin-panel .dsh-weixin-account-value { min-width: 0; margin-left: auto; text-align: right; }
        .dsh-weixin-panel .dsh-weixin-account-value code { overflow-wrap: anywhere; }
        .dsh-weixin-panel .dsh-weixin-account-divider { height: 1px; background: var(--dsw-alias-border-l2, #e5e7eb); }
        .dsh-weixin-panel .dsh-weixin-account-actions { padding-top: 12px; }
        .dsh-weixin-panel .dsh-weixin-settings {
          display: grid;
          gap: 14px;
          padding: 18px 0 4px;
          border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb);
        }
        .dsh-weixin-panel .dsh-weixin-settings h2 { margin: 0; font-size: 16px; line-height: 1.4; font-weight: 600; }
        .dsh-weixin-panel .dsh-weixin-settings p { margin: 0; }
        .dsh-weixin-panel .dsh-weixin-field { display: grid; gap: 6px; min-width: 0; }
        .dsh-weixin-panel .dsh-weixin-field label { font-weight: 500; }
        .dsh-weixin-panel .dsh-weixin-field textarea,
        .dsh-weixin-panel .dsh-weixin-field select {
          width: 100%; min-width: 0; min-height: 44px; padding: 9px 11px;
          border: 1px solid var(--dsw-alias-border-l2, #e5e7eb); border-radius: 10px;
          background: var(--dsw-alias-bg-layer-1, #fff); color: var(--dsw-alias-label-primary, #1f2329);
          font: inherit;
        }
        .dsh-weixin-panel .dsh-weixin-field textarea { min-height: 120px; resize: vertical; line-height: 1.5; }
        .dsh-weixin-panel .dsh-weixin-field textarea:focus-visible,
        .dsh-weixin-panel .dsh-weixin-field select:focus-visible {
          outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4d6bfe)); outline-offset: 2px;
        }
        .dsh-weixin-panel .dsh-weixin-settings-meta { text-align: end; font-size: 12px; }
        .dsh-weixin-panel .dsh-weixin-settings-error { color: var(--dsw-alias-state-error-primary, #c62828); }
        .dsh-weixin-panel .dsh-weixin-settings-save { justify-self: start; }
        .dsh-weixin-panel .dsh-weixin-confirm {
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
          padding-top: 12px;
        }
        .dsh-weixin-panel .dsh-weixin-verify input {
          width: 100%;
          max-width: none;
          min-height: 48px;
          padding: 8px 12px;
          border: 1px solid var(--dsw-alias-border-l2, #e5e7eb);
          border-radius: 12px;
          background: var(--dsw-alias-bg-layer-1, #fff);
          color: var(--dsw-alias-label-primary, #1f2329);
          font: inherit;
          font-size: 18px;
          letter-spacing: .16em;
          text-align: center;
        }
        .dsh-weixin-panel .dsh-weixin-verify input::placeholder {
          color: var(--dsw-alias-label-secondary, #666);
          font-size: 14px;
          letter-spacing: normal;
          opacity: 1;
        }
        .dsh-weixin-panel .dsh-weixin-button {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-height: 44px;
          max-width: 100%;
          padding: 8px 16px;
          border: 1px solid var(--dsw-alias-border-l2, #e5e7eb);
          border-radius: var(--dsw-radius-sm, 8px);
          background: var(--dsw-alias-bg-layer-1, #fff);
          color: var(--dsw-alias-label-primary, #1f2329);
          font: inherit;
          white-space: normal;
          overflow-wrap: anywhere;
          cursor: pointer;
        }
        .dsh-weixin-panel .dsh-weixin-button:hover:not(:disabled) { background: var(--dsw-alias-card-fill); }
        .dsh-weixin-panel .dsh-weixin-button-quiet {
          padding-inline: 12px;
          border-color: transparent;
          background: transparent;
          color: var(--dsw-alias-label-secondary);
        }
        .dsh-weixin-panel .dsh-weixin-button:disabled { cursor: not-allowed; opacity: 0.6; }
        .dsh-weixin-panel .dsh-weixin-button:focus-visible,
        .dsh-weixin-panel .dsh-weixin-verify input:focus-visible {
          outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4d6bfe));
          outline-offset: 2px;
        }
        .dsh-weixin-panel .dsh-weixin-button-primary {
          border-color: var(--dsw-alias-button-primary-fill, #4d6bfe);
          background: var(--dsw-alias-button-primary-fill, #4d6bfe);
          color: var(--dsw-alias-label-primary-inverted, #fff);
        }
        .dsh-weixin-panel .dsh-weixin-button-primary:hover:not(:disabled) {
          border-color: var(--dsw-alias-button-primary-hover, #3b5cf0);
          background: var(--dsw-alias-button-primary-hover, #3b5cf0);
        }
        .dsh-weixin-panel .dsh-weixin-button-danger { color: var(--dsw-alias-state-error-primary, #c62828); }
        .dsh-weixin-panel .dsh-weixin-verify-controls button { min-width: 76px; border-radius: 12px; }
        .dsh-weixin-panel .dsh-weixin-confirm p { flex-basis: 100%; margin: 0; }
        .dsh-weixin-panel [role="status"] { color: var(--dsw-alias-label-secondary, #666); }
        @media (max-width: 480px) {
          .dsh-weixin-panel .dsh-weixin-page h1 { font-size: 22px; }
          .dsh-weixin-panel .dsh-weixin-account-row { flex-wrap: wrap; }
          .dsh-weixin-panel .dsh-weixin-verify input::placeholder { font-size: 13px; }
        }
      `}</style>
      <section className="dsh-weixin-page" aria-labelledby={titleId}>
        {bound && <h1 id={titleId}>{title}</h1>}
        {bound && (requestError || statusError || status.error) && (
          <p className="dsh-weixin-error" role="alert">{requestError ?? statusError ?? status.error}</p>
        )}

        {bound ? (
          <div className="dsh-weixin-account-card">
            <div className="dsh-weixin-account-row dsh-weixin-account-status" role="status" aria-live="polite">
              <span className="dsh-weixin-account-label">{t('status')}</span>
              <span className={`dsh-weixin-status-dot${status.state === 'error' ? ' dsh-weixin-status-dot-error' : ''}`} aria-hidden="true" />
              <span>{statusLabel}</span>
            </div>
            {status.botId && (
              <div className="dsh-weixin-account-row">
                <span className="dsh-weixin-account-label">{t('botId')}</span>
                <span className="dsh-weixin-account-value"><code>{status.botId}</code></span>
              </div>
            )}
            <div className="dsh-weixin-account-divider" />
            {confirmingDisconnect ? (
              <div className="dsh-weixin-confirm" role="group" aria-label={t('disconnectPrompt')}>
                <p>{t('disconnectPrompt')}</p>
                <button
                  ref={confirmButtonRef}
                  className="dsh-weixin-button dsh-weixin-button-danger"
                  type="button"
                  disabled={pending !== null}
                  onClick={() => { void call('disconnect') }}
                >
                  {pending === 'disconnect' ? t('working') : t('disconnectConfirm')}
                </button>
                <button
                  className="dsh-weixin-button"
                  type="button"
                  disabled={pending !== null}
                  onClick={() => setConfirmingDisconnect(false)}
                >
                  {t('disconnectCancel')}
                </button>
              </div>
            ) : (
              <div className="dsh-weixin-account-actions">
                <button
                  ref={disconnectButtonRef}
                  className="dsh-weixin-button dsh-weixin-button-danger"
                  type="button"
                  disabled={pending !== null}
                  onClick={() => setConfirmingDisconnect(true)}
                >
                  {t('disconnect')}
                </button>
              </div>
            )}
            <form className="dsh-weixin-settings" onSubmit={(event) => { void saveSettings(event) }} aria-labelledby={`${titleId}-settings`}>
              <div>
                <h2 id={`${titleId}-settings`}>{t('settingsTitle')}</h2>
                <p id={`${titleId}-settings-description`} className="dsh-weixin-hint">{t('settingsDescription')}</p>
              </div>
              {!settingsLoaded ? (
                <div>
                  {settingsError
                    ? <p className="dsh-weixin-settings-error" role="alert">{settingsError}</p>
                    : <p role="status">{t('settingsLoading')}</p>}
                  {settingsError && <button className="dsh-weixin-button" type="button" onClick={() => setSettingsRetry((value) => value + 1)}>{t('retrySettings')}</button>}
                </div>
              ) : (
                <>
                  <div className="dsh-weixin-field">
                    <label htmlFor={`${titleId}-prompt`}>{t('promptLabel')}</label>
                    <textarea
                      id={`${titleId}-prompt`}
                      aria-describedby={`${titleId}-settings-description ${titleId}-prompt-count`}
                      value={settings.prompt}
                      maxLength={MAX_PROMPT_LENGTH}
                      placeholder={t('promptHint')}
                      disabled={settingsPending}
                      onChange={(event) => {
                        setSettings({ ...settings, prompt: event.currentTarget.value })
                        setSettingsError(null)
                        setSettingsNotice(null)
                      }}
                    />
                    <div className="dsh-weixin-settings-meta">
                      <span id={`${titleId}-prompt-count`}>{t('promptCount').replace('{count}', String(settings.prompt.length))}</span>
                    </div>
                  </div>
                  <div className="dsh-weixin-field">
                    <label htmlFor={`${titleId}-model`}>{t('modelLabel')}</label>
                    <select
                      id={`${titleId}-model`}
                      aria-describedby={models.length === 0 ? `${titleId}-model-hint` : undefined}
                      value={settings.model === null ? '' : modelKey(settings.model)}
                      disabled={settingsPending}
                      onChange={(event) => {
                        const option = models.find((item) => modelKey(item) === event.currentTarget.value)
                        setSettings({ ...settings, model: option ? { provider: option.provider, model: option.model } : null })
                        setSettingsNotice(null)
                      }}
                    >
                      <option value="">{defaultModel
                        ? t('defaultModel').replace('{model}', `${defaultModel.provider}/${defaultModel.model}`)
                        : t('followDefaultModel')}</option>
                      {settings.model !== null && !models.some((item) => modelKey(item) === modelKey(settings.model)) && (
                        <option value={modelKey(settings.model)}>{settings.model.provider}/{settings.model.model} · {t('savedRouteUnavailable')}</option>
                      )}
                      {models.map((item) => (
                        <option key={modelKey(item)} value={modelKey(item)}>{item.providerLabel} · {item.label}</option>
                      ))}
                    </select>
                    {models.length === 0 && <p id={`${titleId}-model-hint`} className="dsh-weixin-hint">{t('noModels')}</p>}
                  </div>
                  {settings.model && ((selectedModel?.reasoningEfforts.length ?? 0) > 0 || settings.model.reasoningEffort) && (
                    <div className="dsh-weixin-field">
                      <label htmlFor={`${titleId}-reasoning`}>{t('reasoningLabel')}</label>
                      <select
                        id={`${titleId}-reasoning`}
                        value={settings.model.reasoningEffort ?? ''}
                        disabled={settingsPending}
                        onChange={(event) => setSettings({
                          ...settings,
                          model: { ...settings.model!, ...(event.currentTarget.value ? { reasoningEffort: event.currentTarget.value } : { reasoningEffort: undefined }) },
                        })}
                      >
                        <option value="">{t('providerDefault')}</option>
                        {settings.model.reasoningEffort && !selectedModel?.reasoningEfforts.some((effort) => effort.id === settings.model?.reasoningEffort) && (
                          <option value={settings.model.reasoningEffort}>{settings.model.reasoningEffort} · {t('savedReasoningUnavailable')}</option>
                        )}
                        {selectedModel?.reasoningEfforts.map((effort) => <option key={effort.id} value={effort.id}>{effort.label}</option>)}
                      </select>
                    </div>
                  )}
                  {settingsError && <p className="dsh-weixin-settings-error" role="alert">{settingsError}</p>}
                  {settingsNotice && <p role="status" aria-live="polite">{settingsNotice}</p>}
                  <button className="dsh-weixin-button dsh-weixin-button-primary dsh-weixin-settings-save" type="submit" disabled={settingsPending || !settingsLoaded}>
                    {settingsPending ? t('settingsSaving') : t('saveSettings')}
                  </button>
                </>
              )}
            </form>
          </div>
        ) : (
          <div className="dsh-weixin-bind-flow">
            <h1 id={titleId} ref={titleRef} tabIndex={-1}>{title}</h1>
            {visibleState !== 'need-verification' && (
              <p className="dsh-weixin-status" role="status">
                {visibleState === 'waiting' && qr ? t('scanHint') : statusLabel}
              </p>
            )}
            {(requestError || statusError || status.error) && (
              <p className="dsh-weixin-error" role="alert">{requestError ?? statusError ?? status.error}</p>
            )}
            {visibleState === 'waiting' && (
              <div className="dsh-weixin-qr">
                <div className="dsh-weixin-qr-frame">
                  {qr
                    ? <img src={qr} alt={t('qrAlt')} width={220} height={220} />
                    : <p>{t('qrMissing')}</p>}
                </div>
              </div>
            )}
            {visibleState === 'need-verification' && (
              <form className="dsh-weixin-verify" onSubmit={(event) => { event.preventDefault(); void call('verify', { code: verificationCode }) }}>
                <div className="dsh-weixin-verify-controls">
                  <input
                    id={`${titleId}-code`}
                    name="verificationCode"
                    aria-label={t('verifyHint')}
                    placeholder={t('verifyHint')}
                    autoComplete="one-time-code"
                    spellCheck={false}
                    inputMode="numeric"
                    maxLength={8}
                    minLength={4}
                    pattern="[0-9]{4,8}"
                    value={verificationCode}
                    onChange={(event) => setVerificationCode(event.currentTarget.value.replace(/\D/g, '').slice(0, 8))}
                  />
                  <button
                    className="dsh-weixin-button dsh-weixin-button-primary"
                    type="submit"
                    disabled={pending !== null || !/^\d{4,8}$/.test(verificationCode)}
                  >
                    {pending === 'verify' ? t('working') : t('verify')}
                  </button>
                </div>
              </form>
            )}
            {(pending === 'refresh' || visibleState === 'waiting' || visibleState === 'disconnected' || visibleState === 'error') && (
              <div className="dsh-weixin-actions">
                <button
                  className="dsh-weixin-button dsh-weixin-button-quiet"
                  type="button"
                  disabled={pending !== null || !statusLoaded}
                  onClick={() => { void refreshQr() }}
                >
                  {pending === 'refresh' ? t('working') : t('refreshQr')}
                </button>
              </div>
            )}
            {statusLoaded && activeLogin && visibleState !== 'waiting' && (
              <div className="dsh-weixin-actions">
                <button
                  className="dsh-weixin-button dsh-weixin-button-quiet"
                  type="button"
                  disabled={pending !== null}
                  onClick={() => { void call('cancel') }}
                >
                  {pending === 'cancel' ? t('working') : t('cancel')}
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  )
}

/** Validate the Host image reference before passing it to an image element. */
function safeQrDataUrl(value: string | undefined): string | undefined {
  if (value === undefined || value.length > 1_000_000) return undefined
  return /^data:image\/png;base64,/i.test(value) ? value : undefined
}

/** Validate the RPC value without trusting any fields from the Host response. */
function parseStatus(value: unknown): WeixinStatus | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const candidate = value as Record<string, unknown>
  if (typeof candidate.state !== 'string' || !VALID_STATES.has(candidate.state)) return undefined
  return {
    state: candidate.state as WeixinStatus['state'],
    ...(typeof candidate.qr === 'string' ? { qr: candidate.qr } : {}),
    ...(typeof candidate.error === 'string' ? { error: candidate.error } : {}),
    ...(typeof candidate.botId === 'string' ? { botId: candidate.botId } : {}),
    ...(candidate.hasCredential === true ? { hasCredential: true } : {}),
  }
}

/** Surface only short Chinese errors supplied by the Host. */
function safeRpcError(value: unknown, fallback: string): string {
  if (typeof value !== 'string' || value.length > 300 || !/[\u3400-\u9fff]/u.test(value)) return fallback
  return value
}

function modelKey(value: { provider: string; model: string } | null | undefined): string {
  return value ? JSON.stringify([value.provider, value.model]) : ''
}

function parseModelSelection(value: unknown): WeixinModelSelection | null | undefined {
  if (value === null) return null
  if (typeof value !== 'object' || value === null) return undefined
  const candidate = value as Record<string, unknown>
  if (typeof candidate.provider !== 'string' || typeof candidate.model !== 'string') return undefined
  return {
    provider: candidate.provider,
    model: candidate.model,
    ...(typeof candidate.reasoningEffort === 'string' ? { reasoningEffort: candidate.reasoningEffort } : {}),
  }
}

function parseSavedSettings(value: unknown): WeixinSettings | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const candidate = value as Record<string, unknown>
  const model = parseModelSelection(candidate.model)
  if (typeof candidate.prompt !== 'string' || candidate.prompt.length > MAX_PROMPT_LENGTH || model === undefined) return undefined
  return { prompt: candidate.prompt, model }
}

function parseSettings(value: unknown): { settings: WeixinSettings; defaultModel: WeixinModelSelection; models: WeixinModel[] } | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const candidate = value as Record<string, unknown>
  const settings = parseSavedSettings(candidate.settings)
  const defaultModel = parseModelSelection(candidate.defaultModel)
  if (settings === undefined || defaultModel === undefined || defaultModel === null || !Array.isArray(candidate.models)) return undefined
  const models: WeixinModel[] = []
  for (const raw of candidate.models) {
    if (typeof raw !== 'object' || raw === null) continue
    const item = raw as Record<string, unknown>
    if (typeof item.provider !== 'string' || typeof item.providerLabel !== 'string'
      || typeof item.model !== 'string' || typeof item.label !== 'string' || !Array.isArray(item.reasoningEfforts)) continue
    const reasoningEfforts = item.reasoningEfforts.flatMap((rawEffort) => {
      if (typeof rawEffort !== 'object' || rawEffort === null) return []
      const effort = rawEffort as Record<string, unknown>
      return typeof effort.id === 'string' && typeof effort.label === 'string'
        ? [{ id: effort.id, label: effort.label }]
        : []
    })
    models.push({ provider: item.provider, providerLabel: item.providerLabel, model: item.model, label: item.label, reasoningEfforts })
  }
  return { settings, defaultModel, models }
}
