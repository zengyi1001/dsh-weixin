import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { MessageHistoryBusiness, MessageHistoryEntry, MessageHistoryGroup, MessageHistoryPage } from './channel/message-history.js'

type HistoryT = PropsLocale<'weixin'>['t']
type HistoryQuery = Record<string, string>
type HistoryPage<T> = { items: T[]; nextCursor?: string }
type RenderMessage = (message: MessageHistoryEntry) => ReactNode

const historyRpc = 'dsh-weixin/message-history'
const businessQuery = { view: 'businesses' }

export function BusinessHistoryPanel({ connection, accountId, t, renderMessage, formatTime }: {
  connection: ConnectionHandle
  accountId?: string
  t: HistoryT
  renderMessage: RenderMessage
  formatTime: (at: number) => string
}) {
  const businesses = useHistoryPage(connection, accountId, businessQuery, isBusiness)
  const [selectedId, setSelectedId] = useState<string>()
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const selected = businesses.page.items.find(item => item.id === selectedId) ?? businesses.page.items[0]

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 240)
    return () => clearTimeout(timer)
  }, [query])

  function selectBusiness(id: string): void {
    if (selected?.id === id) return
    setSelectedId(id)
    setQuery('')
    setSearch('')
  }

  return <div className="dshwx-business-history">
    <style>{`
      .dshwx-business-scroll { max-height:min(63vh, 680px); overflow:auto; }
      .dshwx-business-toolbar { position:relative; z-index:2; display:flex; align-items:center; gap:10px; padding:0 0 12px; border-bottom:1px solid var(--wh-line); }
      .dshwx-business-picker { flex:0 1 260px; position:relative; min-width:130px; }
      .dshwx-business-switch { display:flex; align-items:center; justify-content:space-between; gap:12px; width:100%; min-height:38px; padding:7px 11px; border:1px solid var(--wh-line); border-radius:8px; background:var(--wh-paper); text-align:left; }
      .dshwx-business-switch span:first-child,.dshwx-business-option span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .dshwx-business-popover { position:absolute; top:calc(100% + 6px); left:0; width:max(100%, 225px); padding:8px; border:1px solid var(--wh-line); border-radius:10px; background:var(--wh-paper); box-shadow:0 8px 24px #171c2a24; }
      .dshwx-business-input { min-width:0; min-height:38px; padding:7px 11px; border:1px solid var(--wh-line); border-radius:8px; background:var(--wh-paper); color:var(--wh-ink); font:inherit; }
      .dshwx-business-input:focus-visible { outline:2px solid var(--wh-blue); outline-offset:1px; }
      .dshwx-business-search { flex:1 1 180px; }
      .dshwx-business-popover input { width:100%; }
      .dshwx-business-options { max-height:min(45vh, 260px); margin-top:6px; overflow:auto; }
      .dshwx-business-option { display:flex; align-items:center; justify-content:space-between; gap:8px; width:100%; min-height:36px; padding:7px 9px; border:0; border-radius:6px; background:transparent; text-align:left; }
      .dshwx-business-option[aria-pressed="true"] { color:var(--wh-blue); background:var(--wh-soft); }
      .dshwx-business-group + .dshwx-business-group { border-top:1px solid var(--wh-line); }
      .dshwx-business-group-toggle { display:grid; grid-template-columns:14px minmax(0,1fr) auto; align-items:center; gap:12px; width:100%; border:0; background:transparent; padding:14px 16px; text-align:left; }
      .dshwx-business-group-toggle:hover { background:var(--dsw-alias-fill-secondary, #f3f5f8); }
      .dshwx-business-group-toggle:focus-visible,.dshwx-business-option:focus-visible { outline-offset:-2px; }
      .dshwx-business-arrow { color:var(--wh-blue); font-size:17px; line-height:1; }
      .dshwx-business-group-toggle[aria-expanded="true"] .dshwx-business-arrow { transform:rotate(90deg); }
      .dshwx-business-group-title { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--wh-ink); font-size:14px; font-weight:650; }
      .dshwx-business-group-preview { margin-top:3px; -webkit-line-clamp:1; min-height:0; }
      .dshwx-business-group-time { color:var(--wh-muted); font-size:12px; white-space:nowrap; }
      .dshwx-business-transcript { margin:0 16px 12px; border-inline-start:1px solid var(--wh-line); }
      .dshwx-business-transcript .dshwx-history-item:last-child { border-bottom:0; }
      @container (max-width:550px) {
        .dshwx-business-toolbar { flex-wrap:wrap; }
        .dshwx-business-picker { order:0; flex:1 1 70%; }
        .dshwx-business-toolbar .dshwx-history-refresh { order:1; }
        .dshwx-business-search { order:2; flex-basis:100%; }
        .dshwx-business-group-toggle { gap:8px; padding:12px 10px; }
        .dshwx-business-transcript { margin-inline:10px; }
      }
      @container (max-width:330px) {
        .dshwx-business-picker { flex-basis:55%; }
        .dshwx-business-group-time { font-size:11px; }
      }
    `}</style>
    <div className="dshwx-business-toolbar">
      <BusinessPicker t={t} items={businesses.page.items} selected={selected} onSelect={selectBusiness} />
      <input className="dshwx-business-input dshwx-business-search" type="search" maxLength={200}
        aria-label={t('historySearchHistory')} placeholder={t('historySearchHistory')} value={query}
        disabled={!selected} onChange={event => setQuery(event.target.value)} />
      <button className="dshwx-history-refresh" type="button" disabled={businesses.loading}
        onClick={() => void businesses.load()}>{t('historyRefresh')}</button>
    </div>
    <div className="dshwx-business-scroll">
      {businesses.error ? <HistoryError t={t} retry={() => void businesses.load()} />
        : businesses.loading ? <HistoryLoading t={t} />
          : selected ? <BusinessGroups key={JSON.stringify([selected.id, search])} connection={connection} accountId={accountId}
            t={t} businessId={selected.id} search={search} renderMessage={renderMessage} formatTime={formatTime} />
            : <p className="dshwx-history-state">{t('historyNoBusinesses')}</p>}
    </div>
  </div>
}

function BusinessPicker({ t, items, selected, onSelect }: {
  t: HistoryT
  items: MessageHistoryBusiness[]
  selected?: MessageHistoryBusiness
  onSelect: (id: string) => void
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const label = (item: MessageHistoryBusiness) => {
    if (item.id === 'system:unattributed') return t('historyUnknownBusiness')
    if (item.id === 'builtin:clawbot') return t('title')
    return item.name
  }
  const filtered = items.filter(item => label(item).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))

  useEffect(() => {
    if (open) search.current?.focus()
  }, [open])

  function close(restoreFocus = false): void {
    setOpen(false)
    setQuery('')
    if (restoreFocus) trigger.current?.focus()
  }

  return <div className="dshwx-business-picker" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) close()
  }} onKeyDown={event => {
    if (open && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(true)
    }
  }}>
    <button className="dshwx-business-switch" type="button" ref={trigger} disabled={!selected} aria-expanded={open}
      aria-label={selected ? `${t('historyChooseBusiness')} · ${label(selected)}` : t('historyChooseBusiness')}
      aria-controls={open ? id : undefined} onClick={() => open ? close() : setOpen(true)}>
      <span>{selected ? label(selected) : t('historyChooseBusiness')}</span><span aria-hidden="true">⌄</span>
    </button>
    {open && <div className="dshwx-business-popover" id={id}>
      <input className="dshwx-business-input" type="search" ref={search} value={query}
        aria-label={t('historySearchBusiness')} placeholder={t('historySearchBusiness')}
        onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && filtered.length === 1) {
            event.preventDefault()
            onSelect(filtered[0].id)
            close(true)
          }
        }} />
      <div className="dshwx-business-options" role="group" aria-label={t('historyChooseBusiness')}>
        {filtered.map(item => <button className="dshwx-business-option" type="button" key={item.id}
          aria-pressed={selected?.id === item.id} onClick={() => { onSelect(item.id); close(true) }}>
          <span>{label(item)}</span>{selected?.id === item.id && <span aria-hidden="true">✓</span>}
        </button>)}
        {filtered.length === 0 && <div className="dshwx-history-state" role="status">{t('historyNoBusinessMatches')}</div>}
      </div>
    </div>}
  </div>
}

function BusinessGroups({ connection, accountId, t, businessId, search, renderMessage, formatTime }: {
  connection: ConnectionHandle
  accountId?: string
  t: HistoryT
  businessId: string
  search: string
  renderMessage: RenderMessage
  formatTime: (at: number) => string
}) {
  const query = useMemo<HistoryQuery>(() => ({ view: 'groups', businessId, ...(search ? { search } : {}) }), [businessId, search])
  const groups = useHistoryPage(connection, accountId, query, isGroup)
  const [expanded, setExpanded] = useState<string>()
  return <div aria-live="polite">
    {groups.error && <HistoryError t={t} retry={() => void groups.load(groups.page.nextCursor)} />}
    {groups.loading && groups.page.items.length === 0 ? <HistoryLoading t={t} />
      : !groups.error && groups.page.items.length === 0
        ? <p className="dshwx-history-state">{t(search ? 'historyNoMatches' : 'historyNoGroups')}</p>
        : groups.page.items.map(group => <section className="dshwx-business-group" key={group.id}>
          <button className="dshwx-business-group-toggle" type="button" aria-expanded={expanded === group.id}
            onClick={() => setExpanded(expanded === group.id ? undefined : group.id)}>
            <span className="dshwx-business-arrow" aria-hidden="true">›</span>
            <span>
              <span className="dshwx-business-group-title">{group.kind === 'conversation' ? group.title || t('historyConversation') : t(group.kind === 'push' ? 'historyPush' : 'historyUnthreaded')}</span>
              {group.preview && <span className="dshwx-history-preview dshwx-business-group-preview">{group.preview}</span>}
            </span>
            <time className="dshwx-business-group-time" dateTime={new Date(group.at).toISOString()}>{formatTime(group.at)}</time>
          </button>
          {expanded === group.id && <GroupMessages t={t} connection={connection} accountId={accountId} businessId={businessId}
            group={group} search={search} renderMessage={renderMessage} />}
        </section>)}
    {groups.page.nextCursor && <div className="dshwx-history-more-wrap">
      <button className="dshwx-history-more" type="button" disabled={groups.loading}
        onClick={() => void groups.load(groups.page.nextCursor)}>{t('historyMoreGroups')}</button>
    </div>}
  </div>
}

function GroupMessages({ connection, accountId, t, businessId, group, search, renderMessage }: {
  connection: ConnectionHandle
  accountId?: string
  t: HistoryT
  businessId: string
  group: MessageHistoryGroup
  search: string
  renderMessage: RenderMessage
}) {
  const [showAll, setShowAll] = useState(false)
  const filter = showAll ? '' : search
  return <div className="dshwx-business-transcript" role="group" aria-label={t('historyGroupMessages')}>
    {search && <div className="dshwx-history-more-wrap">
      <button className="dshwx-history-more" type="button" onClick={() => setShowAll(!showAll)}>
        {t(showAll ? 'historyShowMatches' : group.kind === 'conversation' ? 'historyShowFullConversation' : 'historyShowAllMessages')}
      </button>
    </div>}
    <GroupMessageList key={filter} connection={connection} accountId={accountId} t={t} businessId={businessId} groupId={group.id}
      search={filter} renderMessage={renderMessage} />
  </div>
}

function GroupMessageList({ connection, accountId, t, businessId, groupId, search, renderMessage }: {
  connection: ConnectionHandle
  accountId?: string
  t: HistoryT
  businessId: string
  groupId: string
  search: string
  renderMessage: RenderMessage
}) {
  const query = useMemo<HistoryQuery>(() => ({ view: 'group-messages', businessId, groupId, ...(search ? { search } : {}) }),
    [businessId, groupId, search])
  const messages = useHistoryPage(connection, accountId, query, isMessageHistoryEntry)
  return <>
    {messages.error && <HistoryError t={t} retry={() => void messages.load(messages.page.nextCursor)} />}
    {messages.loading && messages.page.items.length === 0 ? <HistoryLoading t={t} />
      : !messages.error && messages.page.items.length === 0 ? <p className="dshwx-history-state">{t('historyEmpty')}</p>
        : messages.page.items.map(renderMessage)}
    {messages.page.nextCursor && <div className="dshwx-history-more-wrap">
      <button className="dshwx-history-more" type="button" disabled={messages.loading}
        onClick={() => void messages.load(messages.page.nextCursor)}>{t('historyLoadMore')}</button>
    </div>}
  </>
}

function HistoryLoading({ t }: { t: HistoryT }) {
  return <div className="dshwx-history-state" role="status">{t('historyLoading')}</div>
}

function HistoryError({ t, retry }: { t: HistoryT; retry: () => void }) {
  return <p className="dshwx-history-state" role="alert">{t('historyLoadError')}{' '}
    <button className="dshwx-history-more" type="button" onClick={retry}>{t('historyRefresh')}</button>
  </p>
}

function useHistoryPage<T>(connection: ConnectionHandle, accountId: string | undefined, query: HistoryQuery, isItem: (value: unknown) => value is T) {
  const [page, setPage] = useState<HistoryPage<T>>({ items: [] })
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(true)
  const controller = useRef<AbortController>()
  const load = useCallback(async (before?: string) => {
    controller.current?.abort()
    const abort = new AbortController()
    controller.current = abort
    setLoading(true)
    setError(false)
    try {
      const result = await connection.rpc.call('/api', historyRpc, { ...query, ...(accountId ? { accountId } : {}), ...(before ? { before } : {}) }, abort.signal)
      if (abort.signal.aborted) return
      if (!result.ok || !isHistoryPage(result.value, isItem)) { setError(true); return }
      const next = result.value
      setPage(previous => before ? { ...next, items: [...previous.items, ...next.items] } : next)
    } catch {
      if (!abort.signal.aborted) setError(true)
    } finally {
      if (!abort.signal.aborted) setLoading(false)
    }
  }, [connection, accountId, query, isItem])

  useEffect(() => {
    void load()
    return () => controller.current?.abort()
  }, [load])

  return { page, error, loading, load }
}

function isDateTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 8.64e15
}

function isBusiness(value: unknown): value is MessageHistoryBusiness {
  if (typeof value !== 'object' || value === null) return false
  const item = value as Record<string, unknown>
  return typeof item.id === 'string' && typeof item.name === 'string'
}

function isGroup(value: unknown): value is MessageHistoryGroup {
  if (typeof value !== 'object' || value === null) return false
  const item = value as Record<string, unknown>
  return typeof item.id === 'string' && typeof item.title === 'string' && isDateTime(item.at)
    && (item.preview === undefined || typeof item.preview === 'string')
    && (item.kind === 'conversation' || item.kind === 'push' || item.kind === 'unthreaded')
}

export function isMessageHistoryEntry(value: unknown): value is MessageHistoryEntry {
  if (typeof value !== 'object' || value === null) return false
  const item = value as Record<string, unknown>
  return typeof item.id === 'string' && (item.direction === 'inbound' || item.direction === 'outbound')
    && typeof item.source === 'string' && typeof item.peer === 'string' && typeof item.status === 'string'
    && isDateTime(item.at) && Array.isArray(item.attachments) && item.attachments.every(name => typeof name === 'string')
}

function isHistoryPage<T>(value: unknown, isItem: (item: unknown) => item is T): value is HistoryPage<T> {
  if (typeof value !== 'object' || value === null) return false
  const page = value as Record<string, unknown>
  return Array.isArray(page.items) && page.items.every(isItem) && (page.nextCursor === undefined || typeof page.nextCursor === 'string')
}

export function isMessageHistoryPage(value: unknown): value is MessageHistoryPage {
  return isHistoryPage(value, isMessageHistoryEntry)
}
