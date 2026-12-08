import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { useCallback, useEffect, useId, useState, type ReactNode } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import styles from './client-styles.js'

const PANEL_ID = 'weekly-report' as MainPanelId
type Period = '本周' | '上周'
interface Report { id: string; period: Period; createdAt: number; fileName: string }
interface WeeklyInjected { connection: ConnectionHandle }
type RpcResult<T> = { ok: true; value: T } | { ok: false; error?: unknown }

export const inject = ['slots', 'connection']

export function apply(ctx: Context): void {
  const connection = ctx.get('connection') as ConnectionHandle
  ctx.inject(['layout'], (pageCtx) => {
    const slots = pageCtx.slots
    if (slots === undefined) return
    const stopMain = slots.inject('main', () => slots.register({ name: 'main', key: PANEL_ID, inject: () => ({ connection }) }, WeeklyReportPanel))
    const stopSidebar = slots.inject('sidebar.panellist', () => slots.register({
      name: 'sidebar.panellist', id: PANEL_ID, order: 45, label: () => '业务周报',
    }, WeeklyReportIcon))
    return () => { stopSidebar(); stopMain() }
  })
}

function WeeklyReportIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M6 3.75h8l4 4v12.5H6a2 2 0 0 1-2-2v-12.5a2 2 0 0 1 2-2Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
    <path d="M14 4v4h4M8 12h8M8 15.5h8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
  </svg>
}

type PanelProps = PropsRuntime<'main'> & InjectFace<WeeklyInjected>
function WeeklyReportPanel({ connection }: PanelProps) {
  const titleId = useId()
  const [reports, setReports] = useState<Report[]>([])
  const [selected, setSelected] = useState<Report | null>(null)
  const [markdown, setMarkdown] = useState('')
  const [period, setPeriod] = useState<Period>('本周')
  const [loading, setLoading] = useState(true)
  const [operation, setOperation] = useState<'create' | 'read' | null>(null)
  const pending = operation !== null
  const [error, setError] = useState('')

  const loadReports = useCallback(async (signal?: AbortSignal) => {
    setLoading(true); setError('')
    try {
      const result = await connection.rpc.call('/api', 'dsh-weekly-report-example/list', {}, signal) as RpcResult<{ reports: Report[] }>
      if (!result.ok || !Array.isArray(result.value.reports)) throw new Error('无法加载周报记录，请稍后重试。')
      setReports(result.value.reports)
    } catch (e) { if (!signal?.aborted) setError(messageOf(e, '无法连接本机 DSH 服务，请稍后重试。')) }
    finally { if (!signal?.aborted) setLoading(false) }
  }, [connection])

  useEffect(() => { const controller = new AbortController(); void loadReports(controller.signal); return () => controller.abort() }, [loadReports])

  const openReport = async (report: Report) => {
    setSelected(report)
    setMarkdown('')
    setError('')
    setOperation('read')
    try {
      const result = await connection.rpc.call('/api', 'dsh-weekly-report-example/read', { id: report.id }) as RpcResult<{ report: Report; markdown: string }>
      if (!result.ok || typeof result.value.markdown !== 'string') throw new Error('无法读取这份周报。')
      setMarkdown(result.value.markdown); setSelected(result.value.report)
    } catch (e) { setError(messageOf(e, '无法读取这份周报。')) }
    finally { setOperation(null) }
  }

  const createReport = async () => {
    setOperation('create')
    setError('')
    setSelected(null)
    setMarkdown('')
    try {
      const result = await connection.rpc.call('/api', 'dsh-weekly-report-example/create', { period }) as RpcResult<{ report: Report; markdown: string }>
      if (!result.ok || typeof result.value.markdown !== 'string') throw new Error('周报生成失败，请稍后重试。')
      setSelected(result.value.report); setMarkdown(result.value.markdown)
      await loadReports()
    } catch (e) { setError(messageOf(e, '周报生成失败，请稍后重试。')) }
    finally { setOperation(null) }
  }

  const download = () => {
    if (!selected || !markdown) return
    const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = selected.fileName
    document.body.append(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return <section className="weekly-report" aria-labelledby={titleId}>
    <style>{styles}</style>
    <header className="weekly-report__header">
      <h1 id={titleId}>业务周报</h1>
      <div className="weekly-report__demo" role="note"><span aria-hidden="true">ⓘ</span> 演示数据</div>
    </header>
    <div className="weekly-report__workspace">
      <aside className="weekly-report__history" aria-label="周报历史">
        <div className="weekly-report__history-head"><h2>历史周报</h2><span>{reports.length}</span></div>
        <div className="weekly-report__period" role="group" aria-label="报告周期">
          {(['本周', '上周'] as const).map(value => <button key={value} type="button" aria-pressed={period === value} className={period === value ? 'is-active' : ''} onClick={() => setPeriod(value)} disabled={pending}>{value}</button>)}
        </div>
        <button className="weekly-report__create" type="button" onClick={() => void createReport()} disabled={pending}>
          {operation === 'create' ? <><span className="weekly-report__spinner" aria-hidden="true" />正在生成</> : <><span aria-hidden="true">＋</span>生成周报</>}
        </button>
        <div className="weekly-report__list" aria-live="polite">
          {loading ? <p className="weekly-report__muted">正在加载…</p> : reports.length === 0 ? <p className="weekly-report__muted">暂无历史周报</p> : reports.map(report => <button key={report.id} type="button" className={`weekly-report__item${selected?.id === report.id ? ' is-selected' : ''}`} onClick={() => void openReport(report)} disabled={pending}>
            <span className="weekly-report__item-title">{report.period}业务周报</span><time dateTime={new Date(report.createdAt).toISOString()}>{formatDate(report.createdAt)}</time>
          </button>)}
        </div>
      </aside>
      <main className="weekly-report__preview" aria-label="周报预览" aria-busy={pending}>
        {error && <div className="weekly-report__error" role="alert">{error}</div>}
        {pending && !markdown ? <div className="weekly-report__empty"><span className="weekly-report__spinner" aria-hidden="true" /><p>正在准备报告…</p></div> : markdown && selected ? <>
          <div className="weekly-report__preview-toolbar"><div><span className="weekly-report__file-mark" aria-hidden="true">MD</span><span>{selected.fileName}</span></div><button type="button" onClick={download}>下载 Markdown <span aria-hidden="true">↓</span></button></div>
          <article className="weekly-report__document"><MarkdownDocument source={markdown} /></article>
        </> : !error && <div className="weekly-report__empty"><div className="weekly-report__empty-icon" aria-hidden="true">▤</div><h2>选择一份周报</h2><p>从左侧打开历史报告，或生成一份新的业务周报。</p></div>}
      </main>
    </div>
  </section>
}

function MarkdownDocument({ source }: { source: string }) {
  const lines = source.split(/\r?\n/)
  const nodes: ReactNode[] = []
  let list: string[] = []
  const flush = (key: number) => {
    if (list.length === 0) return
    nodes.push(<ul key={`ul-${key}`}>{list.map((item, i) => <li key={i}>{item}</li>)}</ul>)
    list = []
  }
  lines.forEach((line, index) => {
    if (/^\s*[-*]\s+/.test(line)) {
      list.push(line.replace(/^\s*[-*]\s+/, ''))
      return
    }
    flush(index)
    const heading = /^(#{1,3})\s+(.+)$/.exec(line)
    const notice = /^>\s*\*\*(.+)\*\*\s*$/.exec(line)
    if (heading) {
      const level = heading[1].length
      nodes.push(level === 1 ? <h1 key={index}>{heading[2]}</h1> : level === 2 ? <h2 key={index}>{heading[2]}</h2> : <h3 key={index}>{heading[2]}</h3>)
    }
    else if (notice) nodes.push(<blockquote key={index}>{notice[1]}</blockquote>)
    else if (line.trim()) nodes.push(<p key={index}>{line}</p>)
  })
  flush(lines.length)
  return <>{nodes}</>
}

const dateFormatter = new Intl.DateTimeFormat('zh-CN', {
  month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit',
})
function formatDate(value: number): string {
  return Number.isFinite(value) ? dateFormatter.format(new Date(value)) : ''
}
function messageOf(error: unknown, fallback: string): string { return error instanceof Error && error.message ? error.message : fallback }
