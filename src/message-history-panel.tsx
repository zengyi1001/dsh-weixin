import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { MessageHistoryDetails, MessageHistoryEntry, MessageHistoryPage } from './channel/message-history.js'

export type MessageHistoryLocaleKey =
  | 'historyTab' | 'historyTitle' | 'historyAll' | 'historyInbound' | 'historyOutbound'
  | 'historyRefresh' | 'historyLoading' | 'historyEmpty' | 'historyLoadMore' | 'historyLoadError'
  | 'historyDetailLoading' | 'historyDetailError' | 'historyNotRecorded' | 'historyChoose' | 'historyBack' | 'historyDirection' | 'historySource'
  | 'historyPeer' | 'historyStatus' | 'historyContent' | 'historyAttachments' | 'historyRouting'
  | 'historyDecision' | 'historyStrategy' | 'historyOutcome' | 'historyCapability' | 'historyConversation'
  | 'historyRequest' | 'historyRelated' | 'historyInboundLabel' | 'historyOutboundLabel'

type HistoryT = PropsLocale<'weixin'>['t']

interface Props {
  connection: ConnectionHandle
  t: HistoryT
}

type DirectionFilter = 'all' | 'inbound' | 'outbound'

const emptyPage: MessageHistoryPage = { items: [] }

/** A compact, timestamped message stream with a route and content inspector. */
export function MessageHistoryPanel({ connection, t }: Props) {
  const titleId = useId()
  const [direction, setDirection] = useState<DirectionFilter>('all')
  const [page, setPage] = useState<MessageHistoryPage>(emptyPage)
  const [selectedId, setSelectedId] = useState<string>()
  const [details, setDetails] = useState<MessageHistoryDetails>()
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState(false)
  const [error, setError] = useState(false)
  const controller = useRef<AbortController>()
  const detailController = useRef<AbortController>()

  const load = useCallback(async (filter: DirectionFilter, before?: string) => {
    const append = Boolean(before)
    controller.current?.abort()
    const abort = new AbortController()
    controller.current = abort
    if (append) setLoadingMore(true)
    else { setLoading(true); setError(false); setPage(emptyPage) }
    try {
      const body: { direction?: 'inbound' | 'outbound'; before?: string } = {}
      if (filter !== 'all') body.direction = filter
      if (before) body.before = before
      const result = await connection.rpc.call('/api', 'dsh-weixin/message-history', body, abort.signal)
      if (abort.signal.aborted) return
      if (!result.ok || !isPage(result.value)) { setError(true); return }
      const nextPage = result.value
      setPage(previous => append
        ? { items: [...previous.items, ...nextPage.items], nextCursor: nextPage.nextCursor }
        : nextPage)
    } catch {
      if (!abort.signal.aborted) setError(true)
    } finally {
      if (!abort.signal.aborted) { setLoading(false); setLoadingMore(false) }
    }
  }, [connection])

  useEffect(() => {
    void load(direction)
    return () => { controller.current?.abort(); detailController.current?.abort() }
  }, [direction, load])

  function closeDetail(): void {
    detailController.current?.abort()
    setSelectedId(undefined)
    setDetails(undefined)
    setDetailLoading(false)
    setDetailError(false)
  }

  const openMessage = useCallback(async (id: string) => {
    detailController.current?.abort()
    const abort = new AbortController()
    detailController.current = abort
    setSelectedId(id)
    setDetails(undefined)
    setDetailLoading(true)
    setDetailError(false)
    try {
      const result = await connection.rpc.call('/api', 'dsh-weixin/message-history', { id }, abort.signal)
      if (abort.signal.aborted) return
      if (!result.ok || !isDetails(result.value) || result.value.message.id !== id) {
        setDetailError(true)
        return
      }
      setDetails(result.value)
    } catch {
      if (!abort.signal.aborted) setDetailError(true)
    } finally {
      if (!abort.signal.aborted) setDetailLoading(false)
    }
  }, [connection])

  const active = details?.message
  const show = (value: string) => (t('historyTab') === '消息记录' ? historyLabelsZh[value] : historyLabelsEn[value]) ?? value
  const directionLabel = (value: MessageHistoryEntry['direction']) => t(value === 'inbound' ? 'historyInboundLabel' : 'historyOutboundLabel')

  return (
    <section className="dshwx-history" aria-labelledby={titleId}>
      <style>{`
        .dshwx-history { --wh-ink: var(--dsw-alias-label-primary, #161a23); --wh-muted: var(--dsw-alias-label-secondary, #5c6576); --wh-line: var(--dsw-alias-border-l2, #e4e8f0); --wh-paper: var(--dsw-alias-card-fill, #fff); --wh-blue: #315ee8; --wh-soft: #eff4ff; color: var(--wh-ink); container-type:inline-size; }
        .dshwx-history * { box-sizing: border-box; }
        .dshwx-history-head { display:flex; align-items:flex-start; justify-content:space-between; gap:16px; margin: 24px 0 16px; }
        .dshwx-history h2 { margin:0; font-size:20px; line-height:1.3; font-weight:650; }
        .dshwx-history-controls { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:14px; }
        .dshwx-history-filters { display:flex; gap:4px; padding:3px; border-radius:10px; background:var(--dsw-alias-fill-secondary, #f3f5f8); }
        .dshwx-history button { color:inherit; font:inherit; cursor:pointer; }
        .dshwx-history-filter,.dshwx-history-refresh,.dshwx-history-back,.dshwx-history-more { min-height:34px; border:0; border-radius:8px; background:transparent; padding:7px 11px; font-size:13px; }
        .dshwx-history-filter[aria-pressed="true"] { color:var(--wh-blue); background:var(--wh-paper); box-shadow:0 1px 3px #18264618; font-weight:600; }
        .dshwx-history-refresh,.dshwx-history-back,.dshwx-history-more { border:1px solid var(--wh-line); background:var(--wh-paper); }
        .dshwx-history-back { display:none; }
        .dshwx-history button:hover:not(:disabled) { color:var(--wh-blue); }
        .dshwx-history button:focus-visible { outline:2px solid var(--wh-blue); outline-offset:2px; }
        .dshwx-history button:disabled { opacity:.55; cursor:wait; }
        .dshwx-history-layout { display:grid; grid-template-columns:minmax(230px, .84fr) minmax(0, 1.45fr); gap:14px; min-height:420px; }
        .dshwx-history-list,.dshwx-history-detail { min-width:0; border:1px solid var(--wh-line); border-radius:12px; background:var(--wh-paper); }
        .dshwx-history-list { overflow:hidden; }
        .dshwx-history-list-items { max-height: min(68vh, 680px); overflow:auto; }
        .dshwx-history-item { display:block; width:100%; border:0; border-bottom:1px solid var(--wh-line); padding:12px 14px; text-align:left; background:transparent; }
        .dshwx-history-item[aria-current="true"] { background:var(--wh-soft); box-shadow:inset 3px 0 var(--wh-blue); }
        .dshwx-history-item-top { display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:6px; font-size:12px; color:var(--wh-muted); }
        .dshwx-history-item-peer { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--wh-ink); font-weight:600; }
        .dshwx-history-badge { flex:none; color:var(--wh-blue); }
        .dshwx-history-preview { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; min-height:20px; color:var(--wh-muted); font-size:13px; line-height:1.5; overflow-wrap:anywhere; }
        .dshwx-history-state { padding:22px 16px; color:var(--wh-muted); text-align:center; font-size:13px; }
        .dshwx-history-detail { padding:18px 20px; }
        .dshwx-history-detail-head { display:flex; align-items:center; justify-content:space-between; gap:12px; padding-bottom:14px; border-bottom:1px solid var(--wh-line); }
        .dshwx-history-detail-head h3 { margin:0; font-size:15px; }
        .dshwx-history-meta { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:14px 20px; padding:16px 0; margin:0; }
        .dshwx-history-meta div { min-width:0; }
        .dshwx-history-meta dt,.dshwx-history-section-label { margin-bottom:5px; color:var(--wh-muted); font-size:11px; font-weight:600; letter-spacing:.02em; }
        .dshwx-history-meta dd { margin:0; overflow-wrap:anywhere; font-size:13px; }
        .dshwx-history-section { padding-top:14px; border-top:1px solid var(--wh-line); }
        .dshwx-history-content { margin:0; white-space:pre-wrap; overflow-wrap:anywhere; font-size:13px; line-height:1.65; }
        .dshwx-history-attachments { display:grid; gap:6px; padding:0; margin:0; list-style:none; }
        .dshwx-history-attachments li { padding:8px 10px; border-radius:7px; background:var(--dsw-alias-fill-secondary, #f5f6f8); font-size:12px; overflow-wrap:anywhere; }
        .dshwx-history-related { display:flex; flex-wrap:wrap; gap:7px; }
        .dshwx-history-related button { border:1px solid var(--wh-line); border-radius:7px; padding:6px 9px; color:var(--wh-blue); background:var(--wh-paper); font-size:12px; }
        .dshwx-history-more-wrap { padding:10px; text-align:center; }
        @container (max-width:620px) { .dshwx-history-layout { grid-template-columns:minmax(0,1fr); min-height:0; } .dshwx-history-layout[data-mobile-detail="true"] .dshwx-history-list { display:none; } .dshwx-history-layout[data-mobile-detail="false"] .dshwx-history-detail { display:none; } .dshwx-history-list-items { max-height:58vh; } .dshwx-history-head { margin-top:18px; } .dshwx-history-back { display:inline-block; } }
        @container (max-width:390px) { .dshwx-history-controls { align-items:flex-start; flex-direction:column; } .dshwx-history-meta { grid-template-columns:1fr; gap:11px; } .dshwx-history-detail { padding:15px; } }
      `}</style>
      <div className="dshwx-history-head">
        <h2 id={titleId}>{t('historyTitle')}</h2>
      </div>
      <div className="dshwx-history-controls">
        <div className="dshwx-history-filters" role="group" aria-label={t('historyDirection')}>
          {(['all', 'inbound', 'outbound'] as const).map(value => <button key={value} className="dshwx-history-filter" type="button" aria-pressed={direction === value} onClick={() => { setDirection(value); closeDetail() }}>{t(value === 'all' ? 'historyAll' : value === 'inbound' ? 'historyInbound' : 'historyOutbound')}</button>)}
        </div>
        <button className="dshwx-history-refresh" type="button" disabled={loading} onClick={() => { closeDetail(); void load(direction) }}>{loading ? t('historyLoading') : t('historyRefresh')}</button>
      </div>
      {error && <p className="dshwx-history-state" role="alert">{t('historyLoadError')} <button type="button" className="dshwx-history-more" onClick={() => void load(direction)}>{t('historyRefresh')}</button></p>}
      <div className="dshwx-history-layout" data-mobile-detail={selectedId ? 'true' : 'false'}>
        <nav className="dshwx-history-list" aria-label={t('historyTitle')}>
          <div className="dshwx-history-list-items" aria-live="polite">
            {loading ? <div className="dshwx-history-state" role="status">{t('historyLoading')}</div>
              : page.items.length === 0 ? <div className="dshwx-history-state">{t('historyEmpty')}</div>
                : page.items.map(item => <button className="dshwx-history-item" key={item.id} type="button" aria-current={selectedId === item.id ? 'true' : undefined} onClick={() => void openMessage(item.id)}>
                  <span className="dshwx-history-item-top"><span className="dshwx-history-item-peer">{show(item.source)}</span><time dateTime={new Date(item.at).toISOString()}>{formatListTime(item.at)}</time></span>
                  <span className="dshwx-history-item-top"><span className="dshwx-history-badge">{directionLabel(item.direction)}</span><span>{show(item.status)}</span></span>
                  <span className="dshwx-history-preview">{item.text || (item.attachments.length ? item.attachments.join('、') : t('historyNotRecorded'))}</span>
                </button>)}
          </div>
          {!loading && page.nextCursor && <div className="dshwx-history-more-wrap"><button className="dshwx-history-more" type="button" disabled={loadingMore} onClick={() => void load(direction, page.nextCursor)}>{loadingMore ? t('historyLoading') : t('historyLoadMore')}</button></div>}
        </nav>
        <article className="dshwx-history-detail" aria-live="polite">
          <div className="dshwx-history-detail-head"><h3>{active ? `${directionLabel(active.direction)} · ${formatDateTime(active.at)}` : t('historyTitle')}</h3><button className="dshwx-history-back" type="button" onClick={closeDetail}>{t('historyBack')}</button></div>
          {detailLoading ? <div className="dshwx-history-state" role="status">{t('historyDetailLoading')}</div>
            : detailError ? <div className="dshwx-history-state" role="alert">{t('historyDetailError')} {selectedId && <button type="button" className="dshwx-history-more" onClick={() => void openMessage(selectedId)}>{t('historyRefresh')}</button>}</div>
            : active ? <>
              <dl className="dshwx-history-meta">
                <Meta label={t('historySource')} value={show(active.source)} /><Meta label={t('historyPeer')} value={active.peer} />
                <Meta label={t('historyStatus')} value={show(active.status)} />{active.requestId && <Meta label={t('historyRequest')} value={active.requestId} />}
              </dl>
              {(active.text || !active.attachments.length) && <section className="dshwx-history-section"><div className="dshwx-history-section-label">{t('historyContent')}</div><p className="dshwx-history-content">{active.text || t('historyNotRecorded')}</p></section>}
              {active.attachments.length > 0 && <section className="dshwx-history-section"><div className="dshwx-history-section-label">{t('historyAttachments')}</div><ul className="dshwx-history-attachments">{active.attachments.map((name, index) => <li key={`${name}-${index}`}>{name}</li>)}</ul></section>}
              {active.route && <section className="dshwx-history-section"><div className="dshwx-history-section-label">{t('historyRouting')}</div><dl className="dshwx-history-meta">
                <Meta label={t('historyDecision')} value={show(active.route.decision)} /><Meta label={t('historyStrategy')} value={show(active.route.strategy)} />
                <Meta label={t('historyOutcome')} value={show(active.route.outcome)} />{active.route.capability && <Meta label={t('historyCapability')} value={active.route.capability} />}
                {active.route.conversationId && <Meta label={t('historyConversation')} value={active.route.conversationId} />}{active.route.requestId && <Meta label={t('historyRequest')} value={active.route.requestId} />}
              </dl></section>}
              {details && details.related.length > 0 && <section className="dshwx-history-section"><div className="dshwx-history-section-label">{t('historyRelated')}</div><div className="dshwx-history-related">{details.related.map(item => <button key={item.id} type="button" onClick={() => void openMessage(item.id)}>{directionLabel(item.direction)} · {formatTime(item.at)} · {show(item.source)}</button>)}</div></section>}
            </> : <div className="dshwx-history-state">{t('historyChoose')}</div>}
        </article>
      </div>
    </section>
  )
}

const historyLabelsZh: Record<string, string> = {
  accepted: '微信接口已接受', received: '已收到', in_flight: '发送中', queued: '已入队', partial: '部分发送',
  blocked: '未发送', unknown: '状态未知', handled: '已处理', selected: '已选中', rejected: '未投递', unavailable: '分派失败',
  default: '交给 ClawBot', invoke: '新开业务会话', continue: '续接业务会话', clarify: '发起澄清',
  confirm: '确认澄清选项', repeatClarification: '继续澄清', catalog: '展示能力', failed: '分派失败',
  approval: '处理审批回复', roleCommand: '处理角色指令', model: 'SuperAgent 模型', control: '通道指令',
  contact: '联系人私聊', fallback: 'ClawBot 会话', scope: '通道范围', exact: '明确匹配', media: '媒体消息', choice: '选项确认',
  legacy: '历史记录', acked: '业务已确认', delivered: '已投递', pending: '待领取',
  leased: '已领取', expired: '已过期', revoked: '授权已撤回',
}
const historyLabelsEn: Record<string, string> = {
  accepted: 'Accepted by Weixin', received: 'Received', in_flight: 'Sending', queued: 'Queued',
  partial: 'Partially sent', blocked: 'Not sent', unknown: 'Unknown', handled: 'Handled', selected: 'Selected',
  rejected: 'Not delivered', unavailable: 'Routing unavailable', default: 'ClawBot conversation',
  invoke: 'New business conversation', continue: 'Resume conversation', clarify: 'Ask for clarification',
  confirm: 'Confirm selection', repeatClarification: 'Repeat clarification', catalog: 'List capabilities', failed: 'Routing failed',
  approval: 'Handle approval reply', roleCommand: 'Handle role command', model: 'SuperAgent model',
  control: 'Channel command', contact: 'Contact chat', fallback: 'ClawBot conversation',
  scope: 'Channel scope', exact: 'Exact match', media: 'Media message', choice: 'Option selected', legacy: 'Previous record', acked: 'Acknowledged', delivered: 'Delivered', pending: 'Pending',
  leased: 'Claimed', expired: 'Expired', revoked: 'Access revoked',
}

function Meta({ label, value }: { label: string; value: string }) {
  return <div><dt>{label}</dt><dd>{value || '—'}</dd></div>
}

function formatListTime(value: number): string {
  const date = new Date(value)
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date)
}

function formatTime(value: number): string {
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? '—' : new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(date)
}

function formatDateTime(value: number): string {
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? '—' : new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date)
}

function isEntry(value: unknown): value is MessageHistoryEntry {
  if (typeof value !== 'object' || value === null) return false
  const item = value as Record<string, unknown>
  return typeof item.id === 'string' && (item.direction === 'inbound' || item.direction === 'outbound')
    && typeof item.source === 'string' && typeof item.peer === 'string' && typeof item.status === 'string'
    && typeof item.at === 'number' && Array.isArray(item.attachments) && item.attachments.every(name => typeof name === 'string')
}

function isPage(value: unknown): value is MessageHistoryPage {
  return typeof value === 'object' && value !== null && Array.isArray((value as Record<string, unknown>).items)
    && ((value as Record<string, unknown>).items as unknown[]).every(isEntry)
    && ((value as Record<string, unknown>).nextCursor === undefined || typeof (value as Record<string, unknown>).nextCursor === 'string')
}

function isDetails(value: unknown): value is MessageHistoryDetails {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Record<string, unknown>
  return isEntry(candidate.message) && Array.isArray(candidate.related) && candidate.related.every(isEntry)
}
