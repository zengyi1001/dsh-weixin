import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { useEffect, useRef, useState } from 'react'
import type {} from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'

const NS = 'settings.weixin'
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
  canPush?: boolean
  ownerGrantAvailable?: boolean
  ownerGranted?: boolean
}

/** Services injected into the Weixin settings section. */
interface WeixinSettingsInjected {
  connection: ConnectionHandle
}

/** Text rendered by the Weixin settings section. */
type WeixinLocaleKey =
  | 'title' | 'description' | 'status' | 'disconnected' | 'starting' | 'waiting' | 'scanned'
  | 'needVerification' | 'connected' | 'error' | 'start' | 'cancel' | 'verify' | 'disconnect'
  | 'verifyHint' | 'verifyPlaceholder' | 'botId' | 'requestFailed' | 'qrAlt' | 'qrMissing'
  | 'pushTitle' | 'pushHint' | 'pushText' | 'pushFile' | 'pushButton' | 'pushNoMessage'
  | 'pushTooLong' | 'pushFileTooLarge' | 'pushNeedsOwner' | 'pushSent' | 'pushThrottle'
  | 'ownerGrantHint' | 'ownerGrant' | 'ownerRevoke'

/** English labels for the DSH settings page. */
const en: Record<WeixinLocaleKey, string> = {
  title: 'Weixin ClawBot',
  description: 'Connect a Weixin account to DeepSeek Harness using iLink.',
  status: 'Status',
  disconnected: 'Not connected',
  starting: 'Preparing QR code…',
  waiting: 'Waiting for QR scan',
  scanned: 'Scanned; waiting for confirmation',
  needVerification: 'Verification code required',
  connected: 'Connected',
  error: 'Connection error',
  start: 'Connect Weixin',
  cancel: 'Cancel login',
  verify: 'Verify',
  disconnect: 'Unlink',
  verifyHint: 'Enter the 4–8 digit code shown in Weixin.',
  verifyPlaceholder: 'Verification code',
  botId: 'Bot ID',
  requestFailed: 'The local DSH service could not be reached. Try again shortly.',
  qrAlt: 'Weixin login QR code',
  qrMissing: 'The QR code is not available yet.',
  pushTitle: 'Send a message to the linked account',
  pushHint: 'Send only to the Weixin account that scanned this QR code. That account must message the bot first.',
  pushText: 'Text (up to 6,000 characters)',
  pushFile: 'File (up to 16 MiB)',
  pushButton: 'Send to linked account',
  pushNoMessage: 'Enter text or choose a file to send.',
  pushTooLong: 'Text must be 6,000 characters or fewer.',
  pushFileTooLarge: 'Files must be 16 MiB or smaller.',
  pushNeedsOwner: 'The QR-code owner must send the bot a Weixin message before pushing.',
  pushSent: 'Message sent to the QR-code owner.',
  pushThrottle: 'Please wait a moment before sending again.',
  ownerGrantHint: 'Only the Weixin account that scanned this QR code is authorized. This binding can use the host-configured remote actions and scheduled messages.',
  ownerGrant: 'Authorize Weixin remote actions',
  ownerRevoke: 'Revoke Weixin remote authorization',
}

/** Simplified Chinese labels for the DSH settings page. */
const zh: Record<WeixinLocaleKey, string> = {
  title: '微信 ClawBot',
  description: '通过 iLink 将微信账号连接到 DeepSeek Harness。',
  status: '连接状态',
  disconnected: '未连接',
  starting: '正在准备二维码…',
  waiting: '等待扫码',
  scanned: '已扫码，等待确认',
  needVerification: '需要验证码',
  connected: '已连接',
  error: '连接出错',
  start: '连接微信',
  cancel: '取消登录',
  verify: '验证',
  disconnect: '解除绑定',
  verifyHint: '请输入微信显示的 4 至 8 位数字验证码。',
  verifyPlaceholder: '验证码',
  botId: 'Bot ID',
  requestFailed: '无法连接本机 DSH 服务，请稍后重试。',
  qrAlt: '微信登录二维码',
  qrMissing: '二维码暂不可用。',
  pushTitle: '向已绑定账号发送消息',
  pushHint: '消息只会发送给扫码绑定的微信本人；请先由该微信账号给机器人发一条消息。',
  pushText: '文字（最多 6000 个字符）',
  pushFile: '文件（最大 16 MiB）',
  pushButton: '发送给绑定账号',
  pushNoMessage: '请输入文字或选择一个文件。',
  pushTooLong: '文字不能超过 6000 个字符。',
  pushFileTooLarge: '文件不能超过 16 MiB。',
  pushNeedsOwner: '请先由扫码绑定的微信账号给机器人发送一条消息。',
  pushSent: '已发送给扫码绑定的微信本人。',
  pushThrottle: '请稍候片刻再发送。',
  ownerGrantHint: '仅限扫码绑定的微信本人。本次绑定可使用宿主所配置的远程操作及定时推送。',
  ownerGrant: '授权微信远程操作',
  ownerRevoke: '撤销微信远程授权',
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Weixin QR login settings. */
    'settings.weixin': WeixinLocaleKey
  }
}

/** Required Client services. */
export const inject = ['slots', 'connection', 'locale']

/** Register the Weixin settings section in the shared Settings page. */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'dsh-weixin: settings locale')
  const t = ctx.locale.bind(NS)
  const connection = ctx.get('connection') as ConnectionHandle
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'weixin',
    order: 30,
    label: () => t('title'),
    locale: NS,
    inject: () => ({ connection }),
  }, WeixinSettingsSection))
}

/** Props supplied by the shared settings renderer. */
type WeixinSettingsSectionProps =
  PropsRuntime<'settings.section'> & PropsLocale<typeof NS> & InjectFace<WeixinSettingsInjected>

/** Render QR login, verification, and connection actions without exposing credentials. */
function WeixinSettingsSection({ t, connection }: WeixinSettingsSectionProps) {
  const [status, setStatus] = useState<WeixinStatus>({ state: 'disconnected' })
  const [verificationCode, setVerificationCode] = useState('')
  const [pending, setPending] = useState<string | null>(null)
  const [requestError, setRequestError] = useState<string | null>(null)
  const [pushText, setPushText] = useState('')
  const [pushFile, setPushFile] = useState<File | null>(null)
  const [pushFeedback, setPushFeedback] = useState<string | null>(null)
  const controller = useRef<AbortController | null>(null)
  const refreshRef = useRef<(() => Promise<void>) | null>(null)
  const mutationGeneration = useRef(0)
  const lastPushAt = useRef(0)

  useEffect(() => {
    const abort = new AbortController()
    controller.current = abort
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
          if (generation === mutationGeneration.current) setRequestError(t('requestFailed'))
          return
        }
        const next = parseStatus(result.value)
        if (next === undefined) {
          if (generation === mutationGeneration.current) setRequestError(t('requestFailed'))
          return
        }
        if (generation !== mutationGeneration.current) return
        setStatus(next)
        setRequestError(null)
      } catch {
        if (mounted && !abort.signal.aborted) setRequestError(t('requestFailed'))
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
      controller.current = null
      abort.abort()
    }
  }, [connection, t])

  const call = async (method: 'start' | 'verify' | 'cancel' | 'disconnect' | 'owner-grant', body: object = {}): Promise<void> => {
    const activeController = controller.current
    if (pending !== null || activeController === null) return
    mutationGeneration.current += 1
    setPending(method)
    setRequestError(null)
    try {
      const result = await connection.rpc.call('/api', `dsh-weixin/${method}`, body, activeController.signal)
      if (activeController.signal.aborted) return
      if (!result.ok) setRequestError(t('requestFailed'))
      else {
        const next = parseStatus(result.value)
        if (next !== undefined) setStatus(next)
        if (method === 'verify') setVerificationCode('')
      }
      await refreshRef.current?.()
    } catch {
      if (!activeController.signal.aborted) setRequestError(t('requestFailed'))
    } finally {
      if (!activeController.signal.aborted) setPending(null)
    }
  }

  const push = async (): Promise<void> => {
    const activeController = controller.current
    if (pending !== null || activeController === null || status.state !== 'connected') return
    if (!status.canPush) {
      setRequestError(t('pushNeedsOwner'))
      return
    }
    const now = Date.now()
    if (now - lastPushAt.current < 1_500) {
      setRequestError(t('pushThrottle'))
      return
    }
    const text = pushText.trim()
    const characterCount = Array.from(text).length
    if (characterCount > 6_000) {
      setRequestError(t('pushTooLong'))
      return
    }
    if (!text && !pushFile) {
      setRequestError(t('pushNoMessage'))
      return
    }
    if (pushFile && pushFile.size > 16 * 1024 * 1024) {
      setRequestError(t('pushFileTooLarge'))
      return
    }

    lastPushAt.current = now
    mutationGeneration.current += 1
    setPending('push')
    setRequestError(null)
    setPushFeedback(null)
    try {
      const file = pushFile
        ? { name: pushFile.name, mime: pushFile.type || 'application/octet-stream', data: await readFileBase64(pushFile, activeController.signal) }
        : undefined
      if (activeController.signal.aborted) return
      const body = { ...(text ? { text } : {}), ...(file ? { file } : {}) }
      const result = await connection.rpc.call('/api', 'dsh-weixin/push', body, activeController.signal)
      if (activeController.signal.aborted) return
      if (!result.ok) {
        setRequestError(safeRpcError(result.error?.message, t('requestFailed')))
      } else {
        const next = parseStatus(result.value)
        if (next !== undefined) {
          setStatus(next)
          if (next.state !== 'error') {
            setPushText('')
            setPushFile(null)
            setPushFeedback(t('pushSent'))
          }
        } else {
          setRequestError(t('requestFailed'))
        }
      }
      await refreshRef.current?.()
    } catch {
      if (!activeController.signal.aborted) setRequestError(t('requestFailed'))
    } finally {
      if (!activeController.signal.aborted) setPending(null)
    }
  }

  const statusLabel = t(status.state === 'need-verification' ? 'needVerification' : status.state)
  const activeLogin = ['starting', 'waiting', 'scanned', 'need-verification'].includes(status.state)
  const canDisconnect = status.state === 'connected' || status.hasCredential === true
  const qr = safeQrDataUrl(status.qr)

  return (
    <section aria-labelledby="dsh-weixin-title" className="dsh-weixin-settings">
      <h2 id="dsh-weixin-title">{t('title')}</h2>
      <p>{t('description')}</p>
      <p role="status" aria-live="polite"><strong>{t('status')}:</strong> {statusLabel}</p>
      {status.error && <p role="alert">{status.error}</p>}
      {requestError && <p role="alert">{requestError}</p>}
      {status.state === 'connected' && status.botId && (
        <p><strong>{t('botId')}:</strong> <code>{status.botId}</code></p>
      )}
      {status.state === 'connected' && (
        <div className="dsh-weixin-push">
          <h3>{t('pushTitle')}</h3>
          <p>{t('pushHint')}</p>
          {!status.canPush && <p role="status">{t('pushNeedsOwner')}</p>}
          <label>
            {t('pushText')}
            <textarea
              value={pushText}
              maxLength={12_000}
              rows={4}
              onChange={(event) => setPushText(Array.from(event.currentTarget.value).slice(0, 6_000).join(''))}
            />
          </label>
          <label>
            {t('pushFile')}
            <input
              type="file"
              onChange={(event) => {
                const selected = event.currentTarget.files?.[0] ?? null
                if (selected && selected.size > 16 * 1024 * 1024) {
                  setPushFile(null)
                  event.currentTarget.value = ''
                  setRequestError(t('pushFileTooLarge'))
                  return
                }
                setRequestError(null)
                setPushFile(selected)
              }}
            />
          </label>
          {pushFeedback && <p role="status" aria-live="polite">{pushFeedback}</p>}
          <button type="button" disabled={pending !== null || !status.canPush} onClick={() => { void push() }}>
            {t('pushButton')}
          </button>
        </div>
      )}
      {status.state === 'connected' && status.ownerGrantAvailable === true && (
        <div className="dsh-weixin-owner-grant">
          <p>{t('ownerGrantHint')}</p>
          <button
            type="button"
            disabled={pending !== null}
            onClick={() => { void call('owner-grant', { enabled: status.ownerGranted !== true }) }}
          >
            {t(status.ownerGranted === true ? 'ownerRevoke' : 'ownerGrant')}
          </button>
        </div>
      )}
      {activeLogin && (
        <div className="dsh-weixin-qr" aria-live="polite">
          {qr ? <img src={qr} alt={t('qrAlt')} width={240} height={240} /> : <p>{t('qrMissing')}</p>}
        </div>
      )}
      {status.state === 'need-verification' && (
        <form onSubmit={(event) => { event.preventDefault(); void call('verify', { code: verificationCode }) }}>
          <p>{t('verifyHint')}</p>
          <label>
            {t('verifyPlaceholder')}
            <input
              autoComplete="one-time-code"
              inputMode="numeric"
              maxLength={8}
              minLength={4}
              pattern="[0-9]{4,8}"
              value={verificationCode}
              onChange={(event) => setVerificationCode(event.currentTarget.value.replace(/\D/g, '').slice(0, 8))}
            />
          </label>
          <button type="submit" disabled={pending !== null || !/^\d{4,8}$/.test(verificationCode)}>{t('verify')}</button>
        </form>
      )}
      <div className="dsh-weixin-actions">
        {(status.state === 'disconnected' || (status.state === 'error' && !status.hasCredential)) && (
          <button type="button" disabled={pending !== null} onClick={() => { void call('start') }}>{t('start')}</button>
        )}
        {activeLogin && (
          <button type="button" disabled={pending !== null} onClick={() => { void call('cancel') }}>{t('cancel')}</button>
        )}
        {canDisconnect && (
          <button type="button" disabled={pending !== null} onClick={() => { void call('disconnect') }}>{t('disconnect')}</button>
        )}
      </div>
    </section>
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
    ...(candidate.canPush === true ? { canPush: true } : {}),
    ...(typeof candidate.ownerGrantAvailable === 'boolean' ? { ownerGrantAvailable: candidate.ownerGrantAvailable } : {}),
    ...(typeof candidate.ownerGranted === 'boolean' ? { ownerGranted: candidate.ownerGranted } : {}),
  }
}

/** Read a file as base64 without spreading a large byte array onto the call stack. */
function readFileBase64(file: File, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    const cleanup = () => signal.removeEventListener('abort', abort)
    const abort = () => {
      reader.abort()
      cleanup()
      reject(new DOMException('File reading was cancelled', 'AbortError'))
    }
    reader.onload = () => {
      cleanup()
      const result = reader.result
      if (typeof result !== 'string') {
        reject(new Error('Could not encode the selected file'))
        return
      }
      const comma = result.indexOf(',')
      if (comma < 0) reject(new Error('Could not encode the selected file'))
      else resolve(result.slice(comma + 1))
    }
    reader.onerror = () => { cleanup(); reject(reader.error ?? new Error('Could not read the selected file')) }
    reader.onabort = () => { cleanup(); reject(new DOMException('File reading was cancelled', 'AbortError')) }
    if (signal.aborted) { abort(); return }
    signal.addEventListener('abort', abort, { once: true })
    reader.readAsDataURL(file)
  })
}

/** Surface only short Chinese errors supplied by the Host. */
function safeRpcError(value: unknown, fallback: string): string {
  if (typeof value !== 'string' || value.length > 300 || !/[\u3400-\u9fff]/u.test(value)) return fallback
  return value
}
