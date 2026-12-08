import { useEffect, useState } from 'react'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { ChannelAccessView } from './channel/access-view.js'

const permissionLabels = {
  'send.text': '向扫码账号发送文字',
  'send.file': '向扫码账号发送文件',
  'inbound.explicit': '接收明确点名的请求',
  'inbound.auto': '接收自动分派的请求',
  'interaction.reply': '在当前任务中回复或追问',
} as const

const messagingPermissions = ['inbound.auto', 'interaction.reply', 'send.text'] as const

const routeDecision: Record<string, string> = {
  default: 'ClawBot 对话', invoke: '新开业务会话', continue: '续接业务会话', clarify: '等待确认', confirm: '确认澄清选项', repeatClarification: '继续澄清', catalog: '能力列表', failed: '分派失败',
}
const routeStrategy: Record<string, string> = {
  scope: '通道范围', media: '媒体消息', choice: '用户确认', exact: '明确匹配', model: '模型判断',
}
const routeOutcome: Record<string, string> = {
  handled: '已处理', selected: '已选中', queued: '已入箱', rejected: '未投递', unavailable: '暂不可用',
}
const routeTime = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })

const statusLabels = { pending: '待审批', approved: '已授权', denied: '已拒绝', revoked: '已撤回' } as const
type Decision = 'approved' | 'denied' | 'revoked'

export function ChannelAccessPanel({ connection }: { connection: ConnectionHandle }) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<ChannelAccessView>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [request, setRequest] = useState<{ id: string; decision: Decision }>()
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    async function load(): Promise<void> {
      setPending(true)
      setError('')
      try {
        const action = request ? 'channel-decide' : 'channel-access'
        const result = await connection.rpc.call('/api', `dsh-weixin/${action}`, request ?? {}, controller.signal)
        if (controller.signal.aborted) return
        if (!result.ok || !result.value || typeof result.value !== 'object' || !Array.isArray((result.value as ChannelAccessView).requests)) {
          setError(request ? '无法更新授权，请刷新后重试。' : '无法读取通道授权，请重试。')
          return
        }
        setView(result.value as ChannelAccessView)
      } catch {
        if (!controller.signal.aborted) setError('无法连接本机 DSH 服务，请重试。')
      } finally {
        if (!controller.signal.aborted) setPending(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [connection, open, request, revision])

  return (
    <details className="dsh-weixin-channel" open={open} onToggle={event => {
      setRequest(undefined)
      setOpen(event.currentTarget.open)
    }}>
      <style>{`
        .dsh-weixin-channel { max-width: 640px; margin-top: 20px; border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb); }
        .dsh-weixin-channel summary { padding: 14px 0; font-weight: 600; cursor: pointer; }
        .dsh-weixin-channel summary:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, #4d6bfe); outline-offset: 2px; }
        .dsh-weixin-channel .channel-summary, .dsh-weixin-channel .channel-actions {
          display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;
        }
        .dsh-weixin-channel .channel-actions { justify-content: flex-start; margin-top: 8px; }
        .dsh-weixin-channel p { margin: 6px 0; }
        .dsh-weixin-channel .channel-requests { list-style: none; padding: 0; margin: 0; }
        .dsh-weixin-channel .channel-requests > li { padding: 14px 0; border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb); }
        .dsh-weixin-channel .channel-permissions { padding-left: 20px; }
      `}</style>
      <summary>通道授权</summary>
      <div aria-busy={pending}>
        <div className="channel-summary">
          <p className="dsh-weixin-hint">
            {view?.routing ? '内置 SuperAgent · 模型统一决策' : view ? `智能分派${view.smartRouting ? '已启用' : '未启用'}` : '正在读取通道状态'}
          </p>
          <button type="button" className="dsh-weixin-button dsh-weixin-button-quiet" disabled={pending} onClick={() => {
            setRequest(undefined)
            setRevision(value => value + 1)
          }}>刷新</button>
        </div>
        {error && <p role="alert">{error}</p>}
        {Boolean(view?.routing?.recent.length) && (
          <details>
            <summary>最近的路由决定</summary>
            <ul className="channel-requests">
              {view?.routing?.recent.map((entry, index) => (
                <li key={`${entry.at}-${index}`}>
                  <time>{routeTime.format(entry.at)}</time>
                  {' · '}{routeDecision[entry.decision] ?? '路由决定'}
                  {entry.capability && ` · ${entry.capability}`}
                  <div className="dsh-weixin-hint">
                    {routeStrategy[entry.strategy] ?? '内置路由'}{' · '}{routeOutcome[entry.outcome] ?? '已记录'}
                    {entry.replied && ' · 微信接口已接受回复'}
                  </div>
                </li>
              ))}
            </ul>
          </details>
        )}
        {view && !view.ready && <p>微信通道服务暂不可用。</p>}
        {view?.ready && view.requests.length === 0 && <p>已安装的插件申请使用微信通道后，会显示在这里。</p>}
        {view && view.requests.length > 0 && (
          <ul className="channel-requests">
            {view.requests.map(item => (
              <li key={item.id}>
                <div className="channel-summary">
                  <strong>{item.target ? `${item.consumer} · ${item.target}` : item.consumer}</strong>
                  <span className="dsh-weixin-hint">{statusLabels[item.status]}</span>
                </div>
                <p className="dsh-weixin-hint">{item.source}</p>
                {item.description && <p>{item.description}</p>}
                <ul className="channel-permissions">
                  {item.permissions.length === messagingPermissions.length && messagingPermissions.every(permission => item.permissions.includes(permission))
                    ? <li>通过微信接收请求、回复并主动发送文字</li>
                    : item.permissions.map(permission => <li key={permission}>{permissionLabels[permission]}</li>)}
                </ul>
                {item.status === 'pending' && <div className="channel-actions">
                  <button type="button" className="dsh-weixin-button dsh-weixin-button-primary" disabled={pending}
                    onClick={() => setRequest({ id: item.id, decision: 'approved' })}>批准申请</button>
                  <button type="button" className="dsh-weixin-button" disabled={pending}
                    onClick={() => setRequest({ id: item.id, decision: 'denied' })}>拒绝</button>
                </div>}
                {item.status === 'approved' && <div className="channel-actions">
                  <button type="button" className="dsh-weixin-button dsh-weixin-button-danger" disabled={pending}
                    onClick={() => setRequest({ id: item.id, decision: 'revoked' })}>撤回授权</button>
                </div>}
                {(item.status === 'denied' || item.status === 'revoked') && <div className="channel-actions">
                  <button type="button" className="dsh-weixin-button" disabled={pending}
                    onClick={() => setRequest({ id: item.id, decision: 'approved' })}>重新授权</button>
                </div>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  )
}
