import { useCallback, useEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type {
  AccountsOverview,
  BindSessionView,
  DshSessionOption,
  WeixinAccountRouting,
  WeixinAccountView,
} from './accounts/types.js'
import { MessageHistoryPanel } from './message-history-panel.js'

const BIND_POLL_MS = 1_500
type UserWorkspaceTab = 'settings' | 'history'

interface AccountDraft {
  label: string
  enabled: boolean
  routing: WeixinAccountRouting
}

function draftFromAccount(account: WeixinAccountView): AccountDraft {
  return {
    label: account.label,
    enabled: account.enabled,
    routing: { ...account.routing },
  }
}

function stateLabel(state: WeixinAccountView['state']): string {
  switch (state) {
    case 'connected': return '在线'
    case 'connecting': return '连接中'
    case 'expired': return '凭据过期'
    case 'disabled': return '已停用'
    case 'error': return '异常'
  }
}

function parseSavedSessionDisplay(savedTitle?: string): { workspace: string; title: string } {
  const raw = savedTitle?.trim()
  if (!raw) return { workspace: '已选会话', title: '未命名会话' }
  const sep = raw.indexOf(' · ')
  if (sep > 0) {
    return { workspace: raw.slice(0, sep), title: raw.slice(sep + 3) || '未命名会话' }
  }
  return { workspace: '已保存会话', title: raw }
}

export function UsersPanel({ connection, t }: { connection: ConnectionHandle; t: PropsLocale<'weixin'>['t'] }) {
  const [overview, setOverview] = useState<AccountsOverview>()
  // Keep the detail pane quiet until the operator chooses an account.
  const [selectedId, setSelectedId] = useState<string>('')
  const [subTab, setSubTab] = useState<UserWorkspaceTab>('settings')
  const [draft, setDraft] = useState<AccountDraft>()
  const [sessions, setSessions] = useState<DshSessionOption[]>([])
  const [sessionQuery, setSessionQuery] = useState('')
  const [sessionsLoading, setSessionsLoading] = useState(false)
  const [verifyCode, setVerifyCode] = useState('')
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameValue, setRenameValue] = useState('')
  const nameInputRef = useRef<HTMLInputElement>(null)
  const nameTriggerRef = useRef<HTMLButtonElement>(null)
  const wasRenameOpenRef = useRef(false)
  const preservedDraftAfterRenameRef = useRef<{ accountId: string; draft: AccountDraft } | null>(null)
  const [sessionPickerOpen, setSessionPickerOpen] = useState(false)
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const bindDialogRef = useRef<HTMLDivElement>(null)
  const addButtonRef = useRef<HTMLButtonElement>(null)
  const bindFocusReturnRef = useRef<HTMLElement | null>(null)
  const bindWasOpenRef = useRef(false)

  const loadOverview = useCallback(async (signal?: AbortSignal) => {
    const result = await connection.rpc.call('/api', 'dsh-weixin/accounts', {}, signal)
    if (!result.ok || !result.value || typeof result.value !== 'object') {
      throw new Error('无法读取微信用户列表，请稍后重试。')
    }
    const next = result.value as AccountsOverview
    setOverview(next)
    setSelectedId(current => {
      if (current && next.accounts.some(item => item.accountId === current)) return current
      return ''
    })
    return next
  }, [connection])

  const loadSessions = useCallback(async (query: string, signal?: AbortSignal) => {
    setSessionsLoading(true)
    try {
      const result = await connection.rpc.call('/api', 'dsh-weixin/sessions', { query }, signal)
      if (result.ok && result.value && typeof result.value === 'object') {
        const items = (result.value as { items?: DshSessionOption[] }).items
        if (Array.isArray(items)) setSessions(items)
      }
    } finally {
      setSessionsLoading(false)
    }
  }, [connection])

  useEffect(() => {
    const abort = new AbortController()
    setPending(true)
    setError('')
    void loadOverview(abort.signal)
      .catch(err => { if (!abort.signal.aborted) setError(err instanceof Error ? err.message : '加载失败。') })
      .finally(() => { if (!abort.signal.aborted) setPending(false) })
    return () => abort.abort()
  }, [loadOverview])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 3500)
    return () => window.clearTimeout(timer)
  }, [notice])

  const selected = overview?.accounts.find(item => item.accountId === selectedId)
  const selectedRevision = selected?.revision

  useEffect(() => {
    if (renameOpen) {
      wasRenameOpenRef.current = true
      nameInputRef.current?.focus()
    } else if (wasRenameOpenRef.current) {
      wasRenameOpenRef.current = false
      nameTriggerRef.current?.focus()
    }
  }, [renameOpen])

  useEffect(() => {
    if (selected) {
      const preserved = preservedDraftAfterRenameRef.current
      if (preserved?.accountId === selected.accountId) {
        setDraft(preserved.draft)
        preservedDraftAfterRenameRef.current = null
      } else {
        setDraft(draftFromAccount(selected))
      }
      setConfirmDisconnect(false)
    } else {
      setDraft(undefined)
    }
  }, [selectedId, selectedRevision])

  useEffect(() => {
    if (draft?.routing.mode !== 'pinned') return
    const abort = new AbortController()
    const timer = setTimeout(() => { void loadSessions(sessionQuery, abort.signal) }, 180)
    return () => { clearTimeout(timer); abort.abort() }
  }, [draft?.routing.mode, sessionQuery, loadSessions])

  const bindState = overview?.bind.state ?? 'idle'
  const bindOpen = Boolean(overview && bindState !== 'idle')
  useEffect(() => {
    if (bindOpen) {
      bindWasOpenRef.current = true
      bindDialogRef.current?.focus()
      return
    }
    if (bindWasOpenRef.current) {
      bindWasOpenRef.current = false
      const origin = bindFocusReturnRef.current
      if (origin?.isConnected && !origin.hasAttribute('disabled')) origin.focus()
      else addButtonRef.current?.focus()
    }
  }, [bindOpen])
  useEffect(() => {
    if (bindState === 'idle' || bindState === 'error') return
    const abort = new AbortController()
    const timer = setInterval(() => {
      void connection.rpc.call('/api', 'dsh-weixin/account-bind-status', {}, abort.signal).then(res => {
        if (!res.ok || !res.value || typeof res.value !== 'object' || abort.signal.aborted) return
        const nextBind = res.value as BindSessionView
        setOverview(prev => prev ? { ...prev, bind: nextBind } : prev)
        if (nextBind.state === 'idle') void loadOverview(abort.signal).catch(() => {})
      }).catch(() => {})
    }, BIND_POLL_MS)
    return () => { clearInterval(timer); abort.abort() }
  }, [bindState, connection, loadOverview])

  async function startBind(accountId?: string): Promise<void> {
    if (!bindOpen && document.activeElement instanceof HTMLElement) {
      bindFocusReturnRef.current = document.activeElement
    }
    setError(''); setNotice(''); setVerifyCode('')
    const res = await connection.rpc.call('/api', 'dsh-weixin/account-bind-start', accountId ? { accountId } : {})
    if (!res.ok || !res.value || typeof res.value !== 'object') {
      setError('无法发起微信扫码，请稍后重试。')
      return
    }
    setOverview(prev => prev ? { ...prev, bind: res.value as BindSessionView } : prev)
  }

  async function submitVerify(): Promise<void> {
    const code = verifyCode
    if (!/^[0-9]{6}$/u.test(code)) {
      setError('请输入手机微信显示的 6 位数字验证码。')
      return
    }
    setError('')
    const res = await connection.rpc.call('/api', 'dsh-weixin/account-bind-verify', { code })
    if (!res.ok) { setError('验证码提交失败，请重试。'); return }
    setVerifyCode('')
    setOverview(prev => prev ? { ...prev, bind: res.value as BindSessionView } : prev)
  }

  async function cancelBind(): Promise<void> {
    setError('')
    const res = await connection.rpc.call('/api', 'dsh-weixin/account-bind-cancel', {})
    if (res.ok && res.value) setOverview(prev => prev ? { ...prev, bind: res.value as BindSessionView } : prev)
    else setError('取消扫码失败，请重试。')
  }

  function handleBindDialogKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault()
      void cancelBind()
      return
    }
    if (event.key !== 'Tab') return
    const focusable = bindDialogRef.current?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )
    if (!focusable?.length) { event.preventDefault(); bindDialogRef.current?.focus(); return }
    const first = focusable[0]!
    const last = focusable[focusable.length - 1]!
    if (event.shiftKey && (document.activeElement === first || document.activeElement === bindDialogRef.current)) {
      event.preventDefault(); last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault(); first.focus()
    }
  }

  function handleRenameDialogKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      if (pending) return
      event.preventDefault()
      closeRename()
      return
    }
    if (event.key === 'Enter' && event.target === nameInputRef.current) {
      if (pending || event.nativeEvent.isComposing) return
      event.preventDefault()
      void saveRename()
      return
    }
    if (event.key !== 'Tab') return
    const focusable = event.currentTarget.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )
    if (!focusable.length) { event.preventDefault(); nameInputRef.current?.focus(); return }
    const first = focusable[0]!
    const last = focusable[focusable.length - 1]!
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
  }

  async function saveAccount(): Promise<void> {
    if (!selected || !draft || pending || pinnedMissingTarget || inboxMissingTarget) return
    setPending(true); setError(''); setNotice('')
    try {
      const res = await connection.rpc.call('/api', 'dsh-weixin/account-configure', {
        accountId: selected.accountId,
        expectedRevision: selected.revision,
        label: draft.label,
        enabled: draft.enabled,
        routing: { ...draft.routing, allowPinnedSession: draft.routing.mode === 'pinned' && draft.routing.allowPinnedSession },
      })
      if (!res.ok || !res.value || typeof res.value !== 'object') {
        setError(res.ok ? '配置未保存，请重试。' : (res.error?.message || '配置未保存，可能有其他窗口修改了该用户。'))
        return
      }
      setOverview(res.value as AccountsOverview)
      setNotice('配置已保存')
    } catch {
      setError('无法保存用户配置，请稍后重试。')
    } finally {
      setPending(false)
    }
  }

  async function disconnectSelected(): Promise<void> {
    if (!selected) return
    setPending(true); setError(''); setNotice('')
    try {
      const res = await connection.rpc.call('/api', 'dsh-weixin/account-disconnect', { accountId: selected.accountId })
      if (!res.ok || !res.value || typeof res.value !== 'object') {
        setError('解绑失败，请稍后重试。')
        return
      }
      const next = res.value as AccountsOverview
      setOverview(next)
      setSelectedId(next.accounts[0]?.accountId ?? '')
      setConfirmDisconnect(false)
      setNotice('已解除该微信账号绑定')
    } finally {
      setPending(false)
    }
  }

  const dirty = Boolean(selected && draft && JSON.stringify(draftFromAccount(selected)) !== JSON.stringify(draft))
  const hasUnsavedChanges = subTab === 'settings' && dirty
  const mayNavigate = (): boolean => {
    if (!hasUnsavedChanges) return true
    return window.confirm('当前页面有未保存的修改。确定放弃修改并离开吗？\n\n选择“取消”可留在此页保存修改。')
  }
  const selectAccount = (accountId: string): void => {
    if (accountId === selectedId || !mayNavigate()) return
    const account = overview?.accounts.find(item => item.accountId === accountId)
    if (!account) return
    setSelectedId(accountId)
    setDraft(draftFromAccount(account))
    setRenameOpen(false)
    setSessionPickerOpen(false)
    setNotice('')
    setError('')
  }

  function closeRename(): void {
    if (pending) return
    setRenameOpen(false)
  }

  async function saveRename(): Promise<void> {
    if (!selected || !draft || pending) return
    const label = renameValue.trim()
    if (!label) { setError('名称不能为空。'); return }
    if (label === selected.label.trim()) return
    const preservedDraft: AccountDraft = { ...draft, label }
    setPending(true); setError(''); setNotice('')
    try {
      const result = await connection.rpc.call('/api', 'dsh-weixin/account-configure', {
        accountId: selected.accountId,
        expectedRevision: selected.revision,
        label,
      })
      if (!result.ok || !result.value || typeof result.value !== 'object') {
        setError(result.ok ? '名称未保存，请重试。' : (result.error?.message || '名称未保存，可能有其他窗口修改了该用户。'))
        return
      }
      const nextOverview = result.value as AccountsOverview
      const nextSelected = nextOverview.accounts.find(account => account.accountId === selected.accountId)
      preservedDraftAfterRenameRef.current = nextSelected?.revision !== selected.revision
        ? { accountId: selected.accountId, draft: preservedDraft }
        : null
      setDraft(preservedDraft)
      setOverview(nextOverview)
      setRenameOpen(false)
      setNotice('名称已保存')
    } catch {
      setError('无法保存名称，请稍后重试。')
    } finally {
      setPending(false)
    }
  }
  const selectTab = (tab: UserWorkspaceTab): void => {
    if (tab === subTab || !mayNavigate()) return
    if (subTab === 'settings' && selected) setDraft(draftFromAccount(selected))
    setSubTab(tab)
  }
  const pinnedMissingTarget = Boolean(
    draft?.routing.mode === 'pinned' && !draft.routing.pinnedSessionId,
  )
  const legacyPinnedTarget = Boolean(
    draft?.routing.mode === 'pinned' && draft.routing.pinnedSessionId && !draft.routing.allowPinnedSession,
  )
  const inboxTargets = overview?.inboxTargets ?? []
  const inboxTargetId = draft?.routing.inboxTargetId
  const inboxTargetAvailable = inboxTargets.some(target => target.id === inboxTargetId)
  const inboxMissingTarget = draft?.routing.mode === 'inbox' && !inboxTargetAvailable
  const showSessionPicker = pinnedMissingTarget || sessionPickerOpen
  const savedDisplay = parseSavedSessionDisplay(draft?.routing.pinnedSessionTitle)
  const selectedDisplayName = draft?.label.trim() || selected?.label || ''
  const currentSessionOption = sessions.find(item => item.sessionId === draft?.routing.pinnedSessionId)
  const currentSessionDisplay = draft?.routing.pinnedSessionId
    ? currentSessionOption
      ? { workspace: currentSessionOption.workspace, title: currentSessionOption.title }
      : savedDisplay
    : undefined

  return (
    <div className="wx-workbench" aria-label="微信用户管理">
      <style>{`
        .wx-workbench {
          flex: 1;
          min-height: 0;
          display: grid;
          grid-template-columns: 224px minmax(0, 1fr);
          grid-template-rows: auto minmax(0, 1fr);
          overflow: hidden;
        }
        .wx-app-head {
          grid-column: 1 / -1;
          padding: 17px 24px;
          border-bottom: 1px solid var(--wx-border);
          font-size: 20px;
          font-weight: 650;
        }

        /* ── Left User Sidebar ── */
        .wx-sidebar {
          display: flex;
          flex-direction: column;
          min-height: 0;
          background: var(--wx-bg);
          border-right: 0.5px solid var(--wx-border-subtle);
        }
        .wx-sidebar-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 18px 16px 14px;
        }
        .wx-brand-name {
          font-size: 14px;
          font-weight: 650;
          letter-spacing: -0.01em;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .wx-user-list {
          flex: 1;
          overflow-y: auto;
          list-style: none;
          margin: 0;
          padding: 0 8px 16px;
          display: flex;
          flex-direction: column;
          gap: 2px;
        }
        .wx-user-row {
          width: 100%;
          text-align: left;
          padding: 9px 10px;
          border: 0;
          border-radius: 9px;
          background: transparent;
          color: inherit;
          font: inherit;
          cursor: pointer;
          display: flex;
          align-items: center;
          gap: 10px;
          transition: background 140ms ease;
        }
        .wx-user-row:hover { background: var(--wx-hover); }
        .wx-user-row:focus-visible { outline: 2px solid var(--wx-brand); outline-offset: -2px; }
        .wx-user-row[aria-current="true"] { background: var(--wx-active); }

        .wx-status-dot {
          width: 8px;
          height: 8px;
          border-radius: 999px;
          display: inline-block;
          flex: none;
        }
        .is-connected { background: var(--wx-green); }
        .is-connecting { background: var(--wx-amber); }
        .is-expired, .is-error { background: var(--wx-danger); }
        .is-disabled { background: var(--wx-ink-3); opacity: 0.6; }

        .wx-user-text { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 2px; }
        .wx-user-name {
          font-size: 13.5px;
          font-weight: 550;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .wx-user-row[aria-current="true"] .wx-user-name { font-weight: 650; }
        .wx-user-sub {
          font-size: 11.5px;
          color: var(--wx-ink-3);
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        /* ── Right Main Canvas ── */
        .wx-canvas {
          position: relative;
          min-width: 0;
          height: 100%;
          overflow-y: auto;
          background: var(--wx-bg);
        }
        .wx-canvas-inner {
          max-width: 920px;
          margin: 0;
          padding: 26px clamp(20px, 3vw, 42px) 48px;
          display: flex;
          flex-direction: column;
          gap: 26px;
        }

        /* Feedback & QR Bind Sheet */
        .wx-toast {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 10px 14px;
          border-radius: 10px;
          font-size: 13px;
          margin: 0;
        }
        .wx-toast.is-error {
          background: color-mix(in srgb, var(--wx-danger) 10%, transparent);
          color: var(--wx-danger);
        }
        .wx-toast.is-notice {
          padding: 0;
          color: var(--wx-green);
        }
        .wx-bind-sheet {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 20px;
          padding: 18px 20px;
          border-radius: 14px;
          background: var(--wx-card);
          border: 0.5px solid var(--wx-border);
          box-shadow: 0 4px 20px rgba(15, 23, 42, 0.06);
        }
        .wx-qr-box {
          width: 152px;
          height: 152px;
          padding: 8px;
          border-radius: 10px;
          background: #ffffff;
          border: 0.5px solid var(--wx-border);
          display: flex;
          align-items: center;
          justify-content: center;
          flex: none;
        }
        .wx-qr-box img { width: 100%; height: 100%; object-fit: contain; display: block; border-radius: 4px; }
        .wx-modal-backdrop {
          position: fixed;
          inset: 0;
          z-index: 10000;
          display: grid;
          place-items: center;
          padding: 24px;
          background: rgba(15, 23, 42, 0.42);
          backdrop-filter: blur(2px);
        }
        .wx-bind-dialog {
          width: min(560px, 100%);
          max-height: min(90vh, 720px);
          overflow-y: auto;
          outline: none;
          background: var(--wx-card);
          color: var(--wx-ink);
          border: 1px solid var(--wx-border);
          border-radius: 16px;
          padding: 22px;
          box-shadow: 0 24px 72px rgba(15, 23, 42, 0.24);
        }
        .wx-bind-dialog .wx-qr-box { width: 168px; height: 168px; }

        /* User Header & Underline Tabs */
        .wx-head {
          display: flex;
          flex-direction: column;
          gap: 18px;
        }
        .wx-head-top {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 16px;
          flex-wrap: wrap;
        }
        .wx-head-id { flex: 1; min-width: 0; }
        .wx-head-title {
          margin: 0;
          font-size: 20px;
          font-weight: 650;
          letter-spacing: -0.02em;
          line-height: 1.25;
          overflow-wrap: anywhere;
        }
        .wx-head-meta {
          display: flex;
          align-items: center;
          gap: 8px;
          margin-top: 3px;
          font-size: 12.5px;
          color: var(--wx-ink-3);
        }
        .wx-binding-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }

        .wx-tabs {
          display: flex;
          gap: 22px;
          border-bottom: 0.5px solid var(--wx-border);
        }
        .wx-tab {
          position: relative;
          padding: 0 2px 10px;
          border: 0;
          background: transparent;
          color: var(--wx-ink-3);
          font: inherit;
          font-size: 13.5px;
          font-weight: 500;
          cursor: pointer;
          transition: color 150ms ease;
        }
        .wx-tab:hover { color: var(--wx-ink); }
        .wx-tab[aria-selected="true"] { color: var(--wx-brand); font-weight: 600; }
        .wx-tab[aria-selected="true"]::after {
          content: '';
          position: absolute;
          left: 0;
          right: 0;
          bottom: -0.5px;
          height: 2px;
          border-radius: 2px;
          background: var(--wx-brand);
        }
        .wx-tab:focus-visible { outline: 2px solid var(--wx-brand); outline-offset: 4px; border-radius: 4px; }

        /* Settings Groups (Apple / Linear clean grouped rows — zero nested box soup) */
        .wx-group { display: flex; flex-direction: column; gap: 0; }
        .wx-group-label {
          margin: 0;
          padding: 0 0 6px;
          font-size: 12px;
          font-weight: 600;
          color: var(--wx-ink-3);
          letter-spacing: 0.02em;
        }
        .wx-card {
          border: 0;
          background: transparent;
          overflow: visible;
        }
        .wx-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 20px;
          padding: 13px 0;
          border-bottom: 1px solid var(--wx-border-subtle);
        }
        .wx-row:first-child { border-top: 0; }
        .wx-row-col {
          display: flex;
          flex-direction: column;
          gap: 8px;
          padding: 10px 0;
          border-bottom: 1px solid var(--wx-border-subtle);
        }
        .wx-row-col:first-child { border-top: 0; }
        .wx-row-copy { flex: 1 1 240px; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
        .wx-row-col > .wx-row-copy { flex: none; }
        .wx-row-title { font-size: 14px; font-weight: 600; color: var(--wx-ink); line-height: 1.4; }
        .wx-row-desc { max-width: 50ch; font-size: 13px; color: var(--wx-ink-3); line-height: 1.5; margin: 0; }

        .wx-input {
          min-height: 34px;
          padding: 6px 11px;
          border-radius: 8px;
          border: 0.5px solid var(--wx-border);
          background: var(--wx-bg);
          color: var(--wx-ink);
          font: inherit;
          font-size: 13px;
          transition: border-color 140ms ease, box-shadow 140ms ease;
        }
        .wx-select { min-width: 152px; max-width: 100%; padding-inline: 10px 25px; cursor: pointer; }
        .wx-input:focus {
          outline: none;
          border-color: var(--wx-brand);
          box-shadow: 0 0 0 3px color-mix(in srgb, var(--wx-brand) 15%, transparent);
        }

        /* Strategy selector */
        .wx-mode-grid { display: inline-flex; flex-wrap: wrap; max-width: 100%; align-items: center; gap: 2px; flex: none; padding: 2px; border: 1px solid var(--wx-border-subtle); border-radius: 8px; }
        .wx-mode-btn {
          text-align: left;
          flex: none;
          padding: 7px 10px;
          border: 0;
          border-radius: 6px;
          background: transparent;
          color: inherit;
          font: inherit;
          cursor: pointer;
          display: flex;
          flex-direction: row;
          gap: 0;
          transition: color 150ms ease;
        }
        .wx-mode-btn:hover { color: var(--wx-brand); }
        .wx-mode-btn:focus-visible { outline: 2px solid var(--wx-brand); outline-offset: 2px; }
        .wx-mode-btn[aria-pressed="true"] { color: var(--wx-brand); background: color-mix(in srgb, var(--wx-brand) 10%, transparent); }
        .wx-mode-title { font-size: 13.5px; font-weight: 600; }
        .wx-rename-trigger { flex: none; }
        .wx-rename-dialog { width: min(420px, 100%); }
        .wx-rename-dialog h3 { margin: 0 0 6px; font-size: 17px; }
        .wx-rename-dialog p { margin: 0 0 16px; color: var(--wx-ink-3); font-size: 13px; }
        .wx-rename-dialog input { width: 100%; }
        .wx-rename-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 20px; }
        .wx-switch {
          display: inline-flex;
          align-items: center;
          width: 38px;
          height: 22px;
          flex: none;
          padding: 2px;
          border: 0;
          border-radius: 999px;
          background: var(--wx-border);
          cursor: pointer;
        }
        .wx-switch span {
          width: 18px;
          height: 18px;
          border-radius: 50%;
          background: var(--wx-card);
        }
        .wx-switch[aria-checked="true"] { background: var(--wx-brand); justify-content: flex-end; }
        .wx-switch:focus-visible { outline: 2px solid var(--wx-brand); outline-offset: 3px; }
        .wx-switch:disabled { opacity: 0.6; cursor: default; }

        /* Session Picker (Workspace + Session Title, zero UUIDs) */
        .wx-session-block { display: flex; flex-direction: column; gap: 8px; }
        .wx-session-block > .wx-row { padding: 0; border-bottom: 0; }
        .wx-session-current { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
        .wx-session-current-copy { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
        .wx-session-current-workspace { color: var(--wx-ink-3); font-size: 12px; }
        .wx-session-current-title { overflow-wrap: anywhere; font-size: 15px; font-weight: 600; }
        .wx-search-bar { display: flex; gap: 8px; align-items: center; }
        .wx-search-field { position: relative; flex: 1; display: flex; align-items: center; }
        .wx-search-field svg { position: absolute; left: 10px; color: var(--wx-ink-3); pointer-events: none; }
        .wx-search-field input { width: 100%; padding-left: 31px; }
        .wx-session-list {
          max-height: 224px;
          overflow-y: auto;
          border-radius: 9px;
          border: 0;
          border-top: 1px solid var(--wx-border-subtle);
          border-bottom: 1px solid var(--wx-border-subtle);
          background: transparent;
          padding: 2px 0;
          display: flex;
          flex-direction: column;
          gap: 2px;
        }
        .wx-session-item {
          width: 100%;
          text-align: left;
          padding: 8px 10px;
          border: 0;
          border-radius: 7px;
          background: transparent;
          color: inherit;
          font: inherit;
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          transition: background 120ms ease;
        }
        .wx-session-item:hover { background: var(--wx-hover); }
        .wx-session-item[aria-selected="true"] { background: var(--wx-active); }
        .wx-session-main { min-width: 0; display: flex; align-items: center; gap: 8px; flex: 1; }
        .wx-ws-pill {
          flex: none;
          max-width: 136px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          padding: 2px 7px;
          border-radius: 5px;
          font-size: 11.5px;
          font-weight: 550;
          background: var(--wx-layer-2);
          color: var(--wx-ink-2);
        }
        .wx-session-item[aria-selected="true"] .wx-ws-pill {
          background: color-mix(in srgb, var(--wx-brand) 15%, var(--wx-card));
          color: var(--wx-brand);
        }
        .wx-session-name {
          font-size: 13px;
          font-weight: 500;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .wx-session-meta { display: inline-flex; align-items: center; gap: 6px; flex: none; font-size: 11.5px; color: var(--wx-green); }
        .wx-session-empty { padding: 18px; text-align: center; font-size: 12.5px; color: var(--wx-ink-3); }

        /* Floating Save Bar (only when dirty) */
        .wx-save-dock {
          position: sticky;
          bottom: -1px;
          margin-top: 0;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 14px;
          padding: 11px 0;
          flex-wrap: wrap;
          background: var(--wx-bg);
          border-top: 1px solid var(--wx-border-subtle);
        }
        .wx-settings-save { border-top: 0; }
        .wx-save-msg { font-size: 13px; color: var(--wx-ink-2); }
        .wx-save-msg.is-warn { color: var(--wx-amber); }

        .wx-empty {
          height: 100%;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          text-align: center;
          padding: 40px 24px;
          gap: 10px;
        }

        @media (max-width: 680px) {
          .wx-workbench { grid-template-columns: 1fr; grid-template-rows: auto auto minmax(0, 1fr); overflow-y: auto; }
          .wx-sidebar { border-right: 0; border-bottom: 0.5px solid var(--wx-border-subtle); }
          .wx-canvas { overflow-y: visible; height: auto; }
          .wx-canvas-inner { padding: 20px 18px 64px; }
          .wx-row { flex-wrap: wrap; gap: 10px; }
          .wx-row-copy { flex-basis: 140px; }
          .wx-binding-actions, .wx-session-current { max-width: 100%; margin-inline-start: auto; }
        }
      `}</style>

      {renameOpen && selected && draft && (
        <div className="wx-modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) closeRename() }}>
          <div
            className="wx-bind-dialog wx-rename-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="wx-rename-title"
            onKeyDown={handleRenameDialogKeyDown}
          >
            <h3 id="wx-rename-title">修改账号名称</h3>
            <p>新名称会显示在微信用户列表中。</p>
            <input
              ref={nameInputRef}
              className="wx-input"
              type="text"
              maxLength={64}
              value={renameValue}
              aria-label="微信账号名称"
              onChange={event => { setRenameValue(event.currentTarget.value); setError('') }}
            />
            {error && <p className="wx-toast is-error" role="alert">{error}</p>}
            <div className="wx-rename-actions">
              <button type="button" className="dsh-weixin-button" disabled={pending} onClick={closeRename}>取消</button>
              <button
                type="button"
                className="dsh-weixin-button dsh-weixin-button-primary"
                disabled={pending || !renameValue.trim() || renameValue.trim() === selected.label.trim()}
                onClick={() => { void saveRename() }}
              >
                {pending ? '正在保存…' : '保存名称'}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="wx-app-head">{t('title')}</div>
      <aside className="wx-sidebar" aria-label="已绑定微信用户">
        <div className="wx-sidebar-head">
          <span className="wx-brand-name">微信用户</span>
          <button
            ref={addButtonRef}
            type="button"
            className="dsh-weixin-button dsh-weixin-button-sm"
            disabled={bindState !== 'idle' && bindState !== 'error'}
            onClick={() => { void startBind() }}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
            扫码添加
          </button>
        </div>

        {!overview && pending && (
          <p className="wx-row-desc" style={{ padding: '12px 16px' }}>正在加载…</p>
        )}
        {overview && overview.accounts.length === 0 && (
          <p className="wx-row-desc" style={{ padding: '12px 16px' }}>
            暂无已绑定微信账号。点击「扫码添加」接入。
          </p>
        )}
        {overview && overview.accounts.length > 0 && (
          <ul className="wx-user-list">
            {overview.accounts.map(account => (
              <li key={account.accountId}>
                <button
                  type="button"
                  className="wx-user-row"
                  aria-current={account.accountId === selectedId ? 'true' : undefined}
                  onClick={() => selectAccount(account.accountId)}
                >
                  <span className={`wx-status-dot is-${account.state}`} aria-hidden="true" />
                  <span className="wx-user-text">
                    <span className="wx-user-name">{account.label}</span>
                    <span className="wx-user-sub">
                      {stateLabel(account.state)}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>

      {/* Right Detail Canvas */}
      <div className="wx-canvas">
        <div className="wx-canvas-inner">
          {error && !bindOpen && !renameOpen && <p className="wx-toast is-error" role="alert">{error}</p>}

          {bindOpen && overview && (
            <div className="wx-modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) void cancelBind() }}>
              <div
                ref={bindDialogRef}
                className="wx-bind-dialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby="wx-bind-title"
                tabIndex={-1}
                onKeyDown={handleBindDialogKeyDown}
              >
              <div className="wx-bind-sheet">
              <div className="wx-qr-box">
                {overview.bind.qr
                  ? <img src={overview.bind.qr} alt="微信登录二维码" />
                  : <span className="wx-row-desc">生成中…</span>}
              </div>
              <div style={{ flex: '1 1 240px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <strong id="wx-bind-title" style={{ fontSize: 15 }}>
                  {overview.bind.accountId ? '重新扫码刷新凭据' : '扫码添加微信用户'}
                </strong>
                <p className="wx-row-desc">
                  {overview.bind.state === 'starting' && '正在向微信服务端申请登录二维码…'}
                  {overview.bind.state === 'waiting' && '使用手机微信扫描二维码。'}
                  {overview.bind.state === 'scanned' && '已扫码，请在手机微信上点击确认登录。'}
                  {overview.bind.state === 'need-verification' && '请输入手机微信显示的 6 位数字验证码。'}
                  {overview.bind.state === 'error' && (overview.bind.error || '二维码已失效，请重新生成。')}
                </p>
                {error && <p className="wx-toast is-error" role="alert">{error}</p>}
                {overview.bind.state === 'need-verification' && (
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      className="wx-input"
                      type="text"
                      inputMode="numeric"
                      placeholder="6 位验证码"
                      value={verifyCode}
                      onChange={e => setVerifyCode(e.currentTarget.value.replace(/[^0-9]/gu, '').slice(0, 6))}
                      aria-label="6 位验证码"
                    />
                    <button type="button" className="dsh-weixin-button dsh-weixin-button-primary" disabled={verifyCode.length !== 6} onClick={() => { void submitVerify() }}>
                      确定
                    </button>
                  </div>
                )}
                <div style={{ display: 'flex', gap: 8 }}>
                  {overview.bind.state === 'error' && (
                    <button type="button" className="dsh-weixin-button dsh-weixin-button-primary dsh-weixin-button-sm" onClick={() => { void startBind(overview.bind.accountId) }}>
                      重新生成
                    </button>
                  )}
                  <button type="button" className="dsh-weixin-button dsh-weixin-button-sm" onClick={() => { void cancelBind() }}>
                    取消
                  </button>
                </div>
              </div>
              </div>
              </div>
            </div>
          )}

          {!selected || !draft ? (
            <div className="wx-empty">
              <strong style={{ fontSize: 16 }}>选择或添加一位微信用户</strong>
              <p className="wx-row-desc" style={{ maxWidth: 360 }}>
                在左侧选择已绑定的微信账号，即可配置独立会话路由、插件推送授权和查看消息记录。
              </p>
              {overview?.accounts.length === 0 && <button
                type="button"
                className="dsh-weixin-button dsh-weixin-button-primary"
                style={{ marginTop: 6 }}
                disabled={bindState !== 'idle' && bindState !== 'error'}
                onClick={() => { void startBind() }}
              >
                扫码添加微信用户
              </button>}
            </div>
          ) : (
            <>
              <header className="wx-head">
                <div className="wx-head-top">
                  <div className="wx-head-id">
                    <div style={{ minWidth: 0 }}>
                      <h2 className="wx-head-title">{selectedDisplayName}</h2>
                      <div className="wx-head-meta">
                        <span className={`wx-status-dot is-${selected.state}`} aria-hidden="true" />
                        <span>{stateLabel(selected.state)}</span>
                      </div>
                    </div>
                  </div>

                  <button
                    ref={nameTriggerRef}
                    type="button"
                    className="dsh-weixin-button dsh-weixin-button-sm wx-rename-trigger"
                    aria-label={`修改名称：${selectedDisplayName}`}
                    onClick={() => { setRenameValue(draft.label); setError(''); setRenameOpen(true) }}
                  >修改名称</button>

                </div>

                <nav className="wx-tabs" role="tablist" aria-label="用户工作区标签">
                  {([
                    ['settings', '会话设置'],
                    ['history', '消息记录'],
                  ] as const).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      className="wx-tab"
                      aria-selected={subTab === key}
                      onClick={() => selectTab(key)}
                    >
                      {label}
                    </button>
                  ))}
                </nav>
              </header>

              {notice && <p className="wx-toast is-notice" role="status">{notice}</p>}

              {selected.error && <p className="wx-toast is-error" role="alert">{selected.error}</p>}

              {subTab === 'history' && (
                <MessageHistoryPanel key={`${selected.accountId}:history`} connection={connection} t={t} accountId={selected.accountId} />
              )}

              {subTab === 'settings' && (
                <>
                  <section className="wx-group">
                    <h3 className="wx-group-label">账号与消息</h3>
                    <div className="wx-row">
                      <div className="wx-row-copy">
                        <span className="wx-row-title">微信绑定</span>
                        <p className="wx-row-desc">{confirmDisconnect ? '解除绑定后，此账号将停止收发微信消息。' : '更新登录凭据或解除此账号的绑定。'}</p>
                      </div>
                      <div className="wx-binding-actions">
                        <button
                          type="button"
                          className="dsh-weixin-button dsh-weixin-button-ghost dsh-weixin-button-sm"
                          onClick={() => { void startBind(selected.accountId) }}
                        >
                          重新扫码
                        </button>
                        {!confirmDisconnect ? (
                          <button
                            type="button"
                            className="dsh-weixin-button dsh-weixin-button-danger dsh-weixin-button-sm"
                            onClick={() => setConfirmDisconnect(true)}
                          >
                            解除绑定
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="dsh-weixin-button dsh-weixin-button-primary dsh-weixin-button-sm"
                              disabled={pending}
                              onClick={() => { void disconnectSelected() }}
                            >
                              确认解绑
                            </button>
                            <button
                              type="button"
                              className="dsh-weixin-button dsh-weixin-button-ghost dsh-weixin-button-sm"
                              onClick={() => setConfirmDisconnect(false)}
                            >
                              取消
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="wx-row">
                      <div className="wx-row-copy">
                        <span className="wx-row-title">微信消息收发</span>
                        <p className="wx-row-desc">关闭后暂停此账号的消息收发。</p>
                      </div>
                      <button type="button" role="switch" className="wx-switch"
                        aria-label="微信消息收发" aria-checked={draft.enabled} disabled={pending}
                        onClick={() => {
                          setDraft({ ...draft, enabled: !draft.enabled })
                        }}
                      ><span aria-hidden="true" /></button>
                    </div>
                  </section>

                  {/* 会话路由 */}
                  <section className="wx-group" id="wx-session-routing" tabIndex={-1}>
                    <h3 className="wx-group-label">会话路由</h3>
                    <div className="wx-card">
                      <div className="wx-row">
                        <div className="wx-row-copy">
                          <span className="wx-row-title">会话模式</span>
                          <p className="wx-row-desc" id="wx-session-mode-description">{draft.routing.mode === 'auto'
                            ? '每个微信私聊使用独立的 DSH 会话，通知发回该会话绑定的微信用户。'
                            : draft.routing.mode === 'pinned'
                              ? '微信消息进入选中的 DSH 会话，沿用它的上下文和工具，该会话可向绑定用户发送通知。'
                              : '微信消息直接交给选中的插件收件箱，该收件箱也可以向此微信用户发送通知。'}</p>
                        </div>
                        <div className="wx-mode-grid" role="group" aria-label="目标会话策略" aria-describedby="wx-session-mode-description">
                          <button
                            type="button"
                            className="wx-mode-btn"
                            aria-pressed={draft.routing.mode === 'auto'}
                            disabled={pending}
                            onClick={() => { setSessionPickerOpen(false); setDraft({ ...draft, routing: { ...draft.routing, mode: 'auto' } }) }}
                          >
                            <span className="wx-mode-title">独立会话</span>
                          </button>

                          <button
                            type="button"
                            className="wx-mode-btn"
                            aria-pressed={draft.routing.mode === 'pinned'}
                            disabled={pending}
                            onClick={() => {
                              if (draft.routing.mode === 'pinned') return
                              setSessionPickerOpen(false)
                              setSessionQuery('')
                              setDraft({ ...draft, routing: { ...draft.routing, mode: 'pinned', allowPinnedSession: true } })
                            }}
                          >
                            <span className="wx-mode-title">指定会话</span>
                          </button>

                          <button
                            type="button"
                            className="wx-mode-btn"
                            aria-pressed={draft.routing.mode === 'inbox'}
                            disabled={pending}
                            onClick={() => {
                              setSessionPickerOpen(false)
                              setDraft({ ...draft, routing: { ...draft.routing, mode: 'inbox' } })
                            }}
                          >
                            <span className="wx-mode-title">收件箱</span>
                          </button>
                        </div>
                      </div>

                      {draft.routing.mode === 'inbox' && (
                        <div className="wx-row">
                          <div className="wx-row-copy">
                            <label className="wx-row-title" htmlFor="wx-inbox-target">接收插件</label>
                            {inboxTargets.length === 0 && <p className="wx-row-desc">当前没有已注册收件箱的插件。</p>}
                            {inboxTargetId && !inboxTargetAvailable && <p className="wx-row-desc">原接收插件已不可用，请重新选择。</p>}
                          </div>
                          <select
                            id="wx-inbox-target"
                            className="wx-input wx-select"
                            value={inboxTargetAvailable ? inboxTargetId : ''}
                            disabled={pending || inboxTargets.length === 0}
                            onChange={event => setDraft({
                              ...draft, routing: { ...draft.routing, inboxTargetId: event.currentTarget.value },
                            })}
                          >
                            <option value="" disabled>选择插件收件箱</option>
                            {inboxTargets.map(target => (
                              <option key={target.id} value={target.id}>{target.plugin} · {target.title}</option>
                            ))}
                          </select>
                        </div>
                      )}

                      {draft.routing.mode === 'pinned' && (
                        <>
                          <div className="wx-row-col wx-session-block">
                            <div className="wx-row">
                              <div className="wx-row-copy">
                                <span className="wx-row-title">目标会话</span>
                                <p className="wx-row-desc">{legacyPinnedTarget
                                  ? '此会话尚未启用。重新选择并保存后开始投递。'
                                  : '接收该账号消息的 DSH 会话。'}</p>
                              </div>
                              {currentSessionDisplay && (
                                <div className="wx-session-current">
                                  <div className="wx-session-current-copy">
                                    <span className="wx-session-current-workspace">{currentSessionDisplay.workspace}</span>
                                    <strong className="wx-session-current-title">{currentSessionDisplay.title}</strong>
                                  </div>
                                  <button
                                    type="button"
                                    className="dsh-weixin-button dsh-weixin-button-sm"
                                    aria-expanded={showSessionPicker}
                                    aria-controls={showSessionPicker ? 'wx-session-list' : undefined}
                                    disabled={pending}
                                    onClick={() => setSessionPickerOpen(open => !open)}
                                  >{showSessionPicker ? '收起' : '更改'}</button>
                                </div>
                              )}
                            </div>

                            {showSessionPicker && (
                              <>
                                <div className="wx-search-bar">
                                  <div className="wx-search-field">
                                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                                      <circle cx="7.2" cy="7.2" r="4.8" stroke="currentColor" strokeWidth="1.6" />
                                      <path d="M11 11l3 3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                                    </svg>
                                    <input
                                      className="wx-input"
                                      type="search"
                                      aria-label="搜索工作区或会话"
                                      placeholder="搜索工作区或会话"
                                      value={sessionQuery}
                                      disabled={pending}
                                      onChange={e => setSessionQuery(e.currentTarget.value)}
                                    />
                                  </div>
                                  <button
                                    type="button"
                                    className="dsh-weixin-button dsh-weixin-button-sm"
                                    disabled={pending || sessionsLoading}
                                    onClick={() => { void loadSessions(sessionQuery) }}
                                  >{sessionsLoading ? '刷新中…' : '刷新'}</button>
                                </div>
                                <div id="wx-session-list" className="wx-session-list" role="listbox" aria-label="已有 DSH 会话">
                                  {sessions.length === 0 && (
                                    <div className="wx-session-empty">
                                      {sessionsLoading ? '正在读取会话…' : '没有找到匹配的 DSH 会话'}
                                    </div>
                                  )}
                                  {sessions.map(item => {
                                    const isPicked = draft.routing.pinnedSessionId === item.sessionId
                                    return (
                                      <button
                                        key={item.sessionId}
                                        type="button"
                                        role="option"
                                        aria-selected={isPicked}
                                        className="wx-session-item"
                                        disabled={pending}
                                        onClick={() => {
                                          setDraft({
                                            ...draft,
                                            routing: {
                                              ...draft.routing,
                                              allowPinnedSession: true,
                                              pinnedSessionId: item.sessionId,
                                              pinnedSessionTitle: `${item.workspace} · ${item.title}`,
                                            },
                                          })
                                          setSessionPickerOpen(false)
                                        }}
                                      >
                                        <span className="wx-session-main">
                                          <span className="wx-ws-pill" title={item.cwd || item.workspace}>{item.workspace}</span>
                                          <span className="wx-session-name" title={item.title}>{item.title}</span>
                                        </span>
                                        <span className="wx-session-meta">
                                          {item.active && <span>活跃</span>}
                                          {isPicked && (
                                            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                                              <path d="M3.5 8.5L6.5 11.5L12.5 4.5" stroke="var(--wx-brand)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                                            </svg>
                                          )}
                                        </span>
                                      </button>
                                    )
                                  })}
                                </div>
                              </>
                            )}
                          </div>

                          <div className="wx-row">
                            <label className="wx-row-title" htmlFor="wx-session-unavailable">目标会话不可用时</label>
                            <select
                              id="wx-session-unavailable"
                              className="wx-input wx-select"
                              value={draft.routing.onPinnedUnavailable}
                              disabled={pending}
                              onChange={event => setDraft({
                                ...draft,
                                routing: {
                                  ...draft.routing,
                                  onPinnedUnavailable: event.currentTarget.value === 'reject' ? 'reject' : 'fallback_auto',
                                },
                              })}
                            >
                              <option value="reject">拒绝并提示</option>
                              <option value="fallback_auto">改用独立会话</option>
                            </select>
                          </div>
                        </>
                      )}
                    </div>
                  </section>

                  {dirty && (
                    <div className="wx-save-dock wx-settings-save" role="region" aria-label="保存配置">
                      <span className={`wx-save-msg${pinnedMissingTarget || inboxMissingTarget ? ' is-warn' : ''}`}>
                        {pinnedMissingTarget ? '请先选择一个目标 DSH 会话' : inboxMissingTarget ? '请先选择插件收件箱' : '配置已修改，尚未保存'}
                      </span>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          type="button"
                          className="dsh-weixin-button dsh-weixin-button-ghost dsh-weixin-button-sm"
                          disabled={pending}
                          onClick={() => {
                            setSessionPickerOpen(false)
                            setSessionQuery('')
                            setDraft(draftFromAccount(selected))
                          }}
                        >
                          放弃
                        </button>
                        <button
                          type="button"
                          className="dsh-weixin-button dsh-weixin-button-primary dsh-weixin-button-sm"
                          disabled={pending || pinnedMissingTarget || inboxMissingTarget}
                          onClick={() => { void saveAccount() }}
                        >
                          {pending ? '正在保存…' : '保存配置'}
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
