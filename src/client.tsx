import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import type {} from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { roleEn, roleZh, WeixinRolesPanel, type RoleLocaleKey } from './roles-panel.js'
import { ChannelAccessPanel } from './channel-access-panel.js'
import { MessageHistoryPanel, type MessageHistoryLocaleKey } from './message-history-panel.js'

const NS = 'weixin'
const PANEL_ID = 'weixin' as MainPanelId
const REFRESH_INTERVAL_MS = 2_000
const PAGE_TABS = ['connection', 'roles', 'history'] as const
type PageTab = typeof PAGE_TABS[number]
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
  activeRoleId?: string
}

/** Services injected into the Weixin connection page. */
interface WeixinPageInjected {
  connection: ConnectionHandle
}

type WeixinLocaleKey =
  | 'title' | 'connectTitle' | 'connectionTab' | 'rolesNeedBinding' | 'goToConnection' | 'status'
  | 'disconnected' | 'starting' | 'waiting' | 'scanned' | 'needVerification' | 'connected' | 'error'
  | 'cancel' | 'verify' | 'disconnect' | 'disconnectPrompt'
  | 'disconnectConfirm' | 'disconnectCancel' | 'verifyHint' | 'botId'
  | 'requestFailed' | 'qrAlt' | 'qrMissing' | 'scanHint' | 'working'
  | 'statusChecking' | 'refreshQr'
  | RoleLocaleKey | MessageHistoryLocaleKey

const en: Record<WeixinLocaleKey, string> = {
  title: 'Weixin ClawBot',
  connectTitle: 'Scan to connect Weixin ClawBot',
  connectionTab: 'Connection',
  rolesNeedBinding: 'Connect Weixin to manage roles.',
  goToConnection: 'Go to Connection',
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
  historyTab: 'Message history', historyTitle: 'Message history',
  historyAll: 'All', historyInbound: 'Received', historyOutbound: 'Sent', historyRefresh: 'Refresh',
  historyLoading: 'Loading messages…', historyEmpty: 'No messages recorded yet.', historyLoadMore: 'Load older messages',
  historyLoadError: 'Could not load message history. Try again.', historyDetailLoading: 'Loading message…', historyDetailError: 'Could not load this message.', historyNotRecorded: 'Content was not recorded.',
  historyChoose: 'Select a message to inspect its content and route.', historyBack: 'Back to messages',
  historyDirection: 'Direction', historySource: 'Source', historyPeer: 'Peer', historyStatus: 'Delivery',
  historyContent: 'Content', historyAttachments: 'Attachments', historyRouting: 'Routing', historyDecision: 'Decision',
  historyStrategy: 'Strategy', historyOutcome: 'Outcome', historyCapability: 'Capability', historyConversation: 'Session',
  historyRequest: 'Request ID', historyRelated: 'Related messages', historyInboundLabel: 'Received', historyOutboundLabel: 'Sent',
  ...roleEn
}

const zh: Record<WeixinLocaleKey, string> = {
  title: '微信 ClawBot',
  connectTitle: '扫码绑定 微信 ClawBot',
  connectionTab: '连接',
  rolesNeedBinding: '绑定微信后即可管理角色。',
  goToConnection: '前往连接',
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
  historyTab: '消息记录', historyTitle: '消息记录',
  historyAll: '全部', historyInbound: '收到', historyOutbound: '发出', historyRefresh: '刷新',
  historyLoading: '正在加载消息…', historyEmpty: '暂无消息记录。', historyLoadMore: '加载更早消息',
  historyLoadError: '无法加载消息记录，请重试。', historyDetailLoading: '正在加载消息…', historyDetailError: '无法读取这条消息。', historyNotRecorded: '正文未记录。',
  historyChoose: '选择一条消息，查看内容和路由信息。', historyBack: '返回消息列表',
  historyDirection: '方向', historySource: '来源', historyPeer: '会话对象', historyStatus: '投递状态',
  historyContent: '内容', historyAttachments: '附件', historyRouting: '路由信息', historyDecision: '决策',
  historyStrategy: '策略', historyOutcome: '结果', historyCapability: '能力', historyConversation: '会话',
  historyRequest: '请求 ID', historyRelated: '关联消息', historyInboundLabel: '收到', historyOutboundLabel: '发出',
  ...roleZh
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

/** Keep the binding flow and role settings in separate views. */
function WeixinPanel({ t, connection }: WeixinPageProps) {
  const titleId = useId()
  const titleRef = useRef<HTMLHeadingElement | null>(null)
  const pageTabs = useRef<Partial<Record<PageTab, HTMLButtonElement>>>({})
  const [activeTab, setActiveTab] = useState<PageTab>('connection')
  const [rolesVisited, setRolesVisited] = useState(false)
  const [status, setStatus] = useState<WeixinStatus>({ state: 'disconnected' })
  const [statusLoaded, setStatusLoaded] = useState(false)
  const bound = statusLoaded && (status.state === 'connected' || status.hasCredential === true)
  const [verificationCode, setVerificationCode] = useState('')
  const [pending, setPending] = useState<string | null>(null)
  const [requestError, setRequestError] = useState<string | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false)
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
      if (activeTab === 'connection') {
        (confirmingDisconnect ? confirmButtonRef : disconnectButtonRef).current?.focus()
      }
      previousConfirmRef.current = confirmingDisconnect
    }
  }, [activeTab, confirmingDisconnect])

  useEffect(() => {
    if (!bound && status.state === 'disconnected' && pending === null && startAfterUnlinkRef.current) {
      startAfterUnlinkRef.current = false
      autoStartAttemptedRef.current = true
      if (activeTab === 'connection') titleRef.current?.focus()
      void call('start')
    }
  }, [activeTab, bound, pending, status.state])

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

  function selectTab(tab: PageTab, focus = false): void {
    setActiveTab(tab)
    if (tab === 'roles') setRolesVisited(true)
    if (focus) pageTabs.current[tab]?.focus()
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, tab: PageTab): void {
    let next: PageTab
    if (event.key === 'Home') next = PAGE_TABS[0]
    else if (event.key === 'End') next = PAGE_TABS[PAGE_TABS.length - 1]
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') next = PAGE_TABS[(PAGE_TABS.indexOf(tab) + (event.key === 'ArrowRight' ? 1 : -1) + PAGE_TABS.length) % PAGE_TABS.length]
    else return
    event.preventDefault()
    selectTab(next, true)
  }

  const visibleState = !statusLoaded || pending === 'start' || pending === 'refresh' ? 'starting' : status.state
  const statusLabel = statusLoaded ? t(visibleState === 'need-verification' ? 'needVerification' : visibleState) : t('statusChecking')
  const activeLogin = ['starting', 'waiting', 'scanned', 'need-verification'].includes(visibleState)
  const qr = safeQrDataUrl(status.qr)

  return (
    <div className="dsh-weixin-panel" style={{ height: '100%', overflowY: 'auto', boxSizing: 'border-box', padding: 'calc(var(--dsh-frame-leading-clearance, 0px) + 64px) clamp(16px, 4vw, 32px) 32px' }}>
      <style>{`
        .dsh-weixin-panel,
        .dsh-weixin-panel * { box-sizing: border-box; }
        .dsh-weixin-panel .dsh-weixin-page {
          width: 100%;
          max-width: 900px;
          margin: 0 auto;
          color: var(--dsw-alias-label-primary, #1f2329);
          font-family: var(--dsw-font-family);
          font-size: 14px;
          line-height: 1.6;
          overflow-wrap: anywhere;
        }
        .dsh-weixin-panel .dsh-weixin-page h1 {
          margin: 0 0 18px;
          font-size: 24px;
          line-height: 1.4;
          font-weight: 600;
          text-wrap: balance;
        }
        .dsh-weixin-panel .dsh-weixin-page-tabs {
          display: flex;
          gap: 18px;
          padding: 0 0 1px;
          border-bottom: 1px solid var(--dsw-alias-border-l2, #e5e7eb);
          margin-bottom: 22px;
        }
        .dsh-weixin-panel .dsh-weixin-page-tab {
          position: relative;
          min-width: 44px;
          min-height: 44px;
          padding: 8px 4px;
          border: 0;
          border-radius: 5px;
          background: transparent;
          color: var(--dsw-alias-label-secondary, #616872);
          font: inherit;
          cursor: pointer;
        }
        .dsh-weixin-panel .dsh-weixin-page-tab[aria-selected="true"] {
          color: var(--dsw-alias-label-primary, #1f2329);
          font-weight: 600;
        }
        .dsh-weixin-panel .dsh-weixin-page-tab:hover {
          color: var(--dsw-alias-label-primary, #1f2329);
        }
        .dsh-weixin-panel .dsh-weixin-page-tab[aria-selected="true"]::after {
          position: absolute;
          inset: auto 0 -2px;
          height: 2px;
          border-radius: 2px 2px 0 0;
          background: var(--dsw-alias-state-business-primary, #4d6bfe);
          content: '';
        }
        .dsh-weixin-panel .dsh-weixin-page-tab:focus-visible,
        .dsh-weixin-panel .dsh-weixin-page-tabpanel:focus-visible {
          outline: 2px solid var(--dsw-focus-ring-color, #4d6bfe);
          outline-offset: 2px;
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
          max-width: 430px;
          margin: 20px auto 0;
        }
        .dsh-weixin-panel .dsh-weixin-actions { display: flex; justify-content: center; width: 100%; }
        .dsh-weixin-panel .dsh-weixin-bind-flow h2 {
          margin: 0;
          font-size: 20px;
          line-height: 1.4;
          text-align: center;
        }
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
        .dsh-weixin-panel .dsh-weixin-connection-details {
          max-width: 640px;
          border: 1px solid var(--dsw-alias-border-l2, #e5e7eb);
          border-radius: 12px;
          padding: 0 18px;
        }
        .dsh-weixin-panel .dsh-weixin-account-meta { margin: 0; }
        .dsh-weixin-panel .dsh-weixin-account-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 4px 16px;
          padding: 15px 0;
        }
        .dsh-weixin-panel .dsh-weixin-account-row + .dsh-weixin-account-row,
        .dsh-weixin-panel .dsh-weixin-account-actions { border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb); }
        .dsh-weixin-panel .dsh-weixin-account-row dt {
          color: var(--dsw-alias-label-secondary, #616872);
        }
        .dsh-weixin-panel .dsh-weixin-account-row dd { margin: 0; min-width: 0; }
        .dsh-weixin-panel .dsh-weixin-account-actions { padding: 8px 0; }
        .dsh-weixin-panel .dsh-weixin-account-status { display: inline-flex; align-items: center; gap: 7px; }
        .dsh-weixin-panel .dsh-weixin-status-dot {
          flex: none;
          width: 7px;
          height: 7px;
          border-radius: 50%;
          background: var(--dsw-alias-state-success-primary, #238853);
        }
        .dsh-weixin-panel .dsh-weixin-status-dot-error { background: var(--dsw-alias-state-error-primary, #c62828); }
        .dsh-weixin-panel .dsh-weixin-account-id { overflow-wrap: anywhere; }
        .dsh-weixin-panel .dsh-weixin-roles-empty {
          display: grid;
          justify-items: start;
          gap: 8px;
        }
        .dsh-weixin-panel .dsh-weixin-roles-empty p { margin: 0; }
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
          .dsh-weixin-panel .dsh-weixin-verify input::placeholder { font-size: 13px; }
        }
      `}</style>
      <section className="dsh-weixin-page" aria-labelledby={titleId}>
        <h1 id={titleId}>{t('title')}</h1>
        <div className="dsh-weixin-page-tabs" role="tablist" aria-label={t('title')}>
          {PAGE_TABS.map(tab => (
            <button
              key={tab}
              ref={node => {
                if (node) pageTabs.current[tab] = node
                else delete pageTabs.current[tab]
              }}
              id={`${titleId}-tab-${tab}`}
              className="dsh-weixin-page-tab"
              type="button"
              role="tab"
              aria-controls={`${titleId}-panel-${tab}`}
              aria-selected={activeTab === tab}
              tabIndex={activeTab === tab ? 0 : -1}
              onClick={() => selectTab(tab)}
              onKeyDown={event => onTabKeyDown(event, tab)}
            >
              {t(tab === 'connection' ? 'connectionTab' : tab === 'roles' ? 'rolesTitle' : 'historyTab')}
            </button>
          ))}
        </div>

        <div id={`${titleId}-panel-connection`} className="dsh-weixin-page-tabpanel" role="tabpanel"
          aria-labelledby={`${titleId}-tab-connection`} tabIndex={0} hidden={activeTab !== 'connection'}>
          {bound ? (
            <>
              <div className="dsh-weixin-connection-details">
                <dl className="dsh-weixin-account-meta">
                  <div className="dsh-weixin-account-row">
                    <dt>{t('status')}</dt>
                    <dd>
                      <span className="dsh-weixin-account-status" role="status">
                        <span className={`dsh-weixin-status-dot${status.state === 'error' ? ' dsh-weixin-status-dot-error' : ''}`} aria-hidden="true" />
                        {statusLabel}
                      </span>
                    </dd>
                  </div>
                  {status.botId && (
                    <div className="dsh-weixin-account-row">
                      <dt>{t('botId')}</dt>
                      <dd className="dsh-weixin-account-id"><code>{status.botId}</code></dd>
                    </div>
                  )}
                </dl>
                <div className="dsh-weixin-account-actions">
                  {!confirmingDisconnect ? (
                    <button
                      ref={disconnectButtonRef}
                      className="dsh-weixin-button dsh-weixin-button-quiet"
                      type="button"
                      disabled={pending !== null}
                      onClick={() => setConfirmingDisconnect(true)}
                    >
                      {t('disconnect')}
                    </button>
                  ) : (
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
                  )}
                </div>
              </div>
              {status.state === 'connected' && <ChannelAccessPanel connection={connection} />}
              {(requestError || statusError || status.error) && (
                <p className="dsh-weixin-error" role="alert">{requestError ?? statusError ?? status.error}</p>
              )}
            </>
          ) : (
            <div className="dsh-weixin-bind-flow">
              <h2 ref={titleRef} tabIndex={-1}>{t('connectTitle')}</h2>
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
        </div>

        <div id={`${titleId}-panel-roles`} className="dsh-weixin-page-tabpanel" role="tabpanel"
          aria-labelledby={`${titleId}-tab-roles`} tabIndex={0} hidden={activeTab !== 'roles'}>
          {bound ? rolesVisited && (
            <WeixinRolesPanel key={status.botId ?? 'weixin'} t={t} connection={connection} observedRoleId={status.activeRoleId} />
          ) : statusLoaded ? (
            <div className="dsh-weixin-roles-empty">
              <p>{t('rolesNeedBinding')}</p>
              <button type="button" className="dsh-weixin-button" onClick={() => selectTab('connection', true)}>
                {t('goToConnection')}
              </button>
            </div>
          ) : (
            <p role={statusError ? 'alert' : 'status'}>{statusError ?? t('statusChecking')}</p>
          )}
        </div>

        <div id={`${titleId}-panel-history`} className="dsh-weixin-page-tabpanel" role="tabpanel"
          aria-labelledby={`${titleId}-tab-history`} tabIndex={0} hidden={activeTab !== 'history'}>
          {activeTab === 'history' && <MessageHistoryPanel connection={connection} t={t} />}
        </div>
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
    ...(typeof candidate.activeRoleId === 'string' ? { activeRoleId: candidate.activeRoleId } : {}),
    ...(candidate.hasCredential === true ? { hasCredential: true } : {}),
  }
}

/** Surface only short Chinese errors supplied by the Host. */
function safeRpcError(value: unknown, fallback: string): string {
  if (typeof value !== 'string' || value.length > 300 || !/[\u3400-\u9fff]/u.test(value)) return fallback
  return value
}
