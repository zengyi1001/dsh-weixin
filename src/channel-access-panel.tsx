import { useEffect, useState } from 'react'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { ChannelAccessView } from './channel/access-view.js'

export function ChannelAccessPanel({ connection, accountId, onDirtyChange }: {
  connection: ConnectionHandle
  accountId: string
  onDirtyChange?: (dirty: boolean) => void
}) {
  const [view, setView] = useState<ChannelAccessView>()
  const [selection, setSelection] = useState<string[]>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [pending, setPending] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setPending(true)
    setError('')
    setNotice('')
    setSelection(undefined)
    void connection.rpc.call('/api', 'dsh-weixin/channel-access', { accountId }, controller.signal).then(result => {
      if (controller.signal.aborted) return
      if (!result.ok || !result.value || typeof result.value !== 'object') {
        setError('无法读取插件授权设置，请重试。')
        return
      }
      setView(result.value as ChannelAccessView)
    }).catch(() => {
      if (!controller.signal.aborted) setError('无法连接本机 DSH 服务，请重试。')
    }).finally(() => {
      if (!controller.signal.aborted) setPending(false)
    })
    return () => controller.abort()
  }, [connection, accountId])

  const settings = view?.settings
  const plugins = (view?.plugins ?? []).filter(plugin => plugin.push)
  const supportedIds = plugins.map(plugin => plugin.id)
  const saved = settings?.pushRestricted
    ? settings.pushPlugins
    : supportedIds
  const authorized = new Set(selection ?? saved)
  const dirty = Boolean(settings && selection && (
    !settings.pushRestricted || selection.length !== saved.length || saved.some(id => !authorized.has(id))
  ))

  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])

  function editSelection(ids: string[]): void {
    setError('')
    setNotice('')
    setSelection(ids)
  }

  async function save(): Promise<void> {
    if (!settings || !selection || !dirty || pending) return
    setPending(true)
    setError('')
    setNotice('')
    try {
      const result = await connection.rpc.call('/api', 'dsh-weixin/channel-configure', {
        accountId,
        expectedRevision: settings.revision,
        bindingId: settings.bindingId,
        mode: 'normal',
        inboundPlugins: settings.inboundPlugins,
        pushRestricted: true,
        pushPlugins: selection,
      })
      if (!result.ok || !result.value || typeof result.value !== 'object') {
        setError('设置未保存。可能有其他窗口更新了授权，请刷新后重试。')
        return
      }
      setView(result.value as ChannelAccessView)
      setSelection(undefined)
      setNotice('插件授权已保存')
    } catch {
      setError('无法保存插件授权设置，请重试。')
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="wx-group" aria-labelledby="plugin-access-title">
      <style>{`
        .wx-push-heading {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 8px 16px;
          padding-bottom: 8px;
          border-bottom: 1px solid var(--wx-border-subtle);
        }
        .wx-push-heading .wx-group-label { padding: 0; }
        .wx-push-actions { display: flex; flex-wrap: wrap; gap: 8px; }
        .wx-push-row .wx-row-title { min-width: 0; overflow-wrap: anywhere; }
        .wx-push-row .wx-row-desc { flex: none; }
      `}</style>

      <div className="wx-push-heading">
        <div>
          <h3 id="plugin-access-title" className="wx-group-label">已授权的推送插件</h3>
          <p className="wx-row-desc">仅列出已安装并注册微信推送能力的插件。</p>
        </div>
        {view?.ready && settings && plugins.some(plugin => !authorized.has(plugin.id)) && (
          <select className="wx-input wx-select" aria-label="添加推送插件" value="" disabled={pending}
            onChange={event => editSelection([...authorized, event.currentTarget.value])}>
            <option value="" disabled>添加插件</option>
            {plugins.filter(plugin => !authorized.has(plugin.id)).map(plugin => (
              <option key={plugin.id} value={plugin.id}>{plugin.title}</option>
            ))}
          </select>
        )}
      </div>
      {error && <p className="wx-toast is-error" role="alert">{error}</p>}
      {notice && <p className="wx-toast is-notice" role="status">{notice}</p>}
      {pending && !view && <p className="wx-row-desc" role="status">正在读取插件授权…</p>}
      {view && !view.ready && <p className="wx-row-desc" role="status">该账号尚未完成绑定，请先扫码绑定后再配置插件授权。</p>}

      {view?.ready && settings && (
        <>
          {plugins.length === 0 && (
            <div className="wx-row">
              <p className="wx-row-desc">当前没有可授权推送的已安装插件。</p>
            </div>
          )}
          {plugins.length > 0 && !plugins.some(plugin => authorized.has(plugin.id)) && <div className="wx-row"><p className="wx-row-desc">还没有授权的推送插件。</p></div>}
          {!settings.pushRestricted && supportedIds.length > 0 && (
            <p className="wx-row-desc wx-push-legacy-note">当前授权覆盖所有支持推送的插件。保存变更后将以此处列表为准。</p>
          )}
          {plugins.filter(plugin => authorized.has(plugin.id)).map(plugin => (
            <div className="wx-row wx-push-row" key={plugin.id}>
              <span className="wx-row-title">{plugin.title}</span>
              <button type="button" role="switch" className="wx-switch" disabled={pending}
                aria-label={`允许${plugin.title}主动推送`} aria-checked={true}
                onClick={() => editSelection([...authorized].filter(id => id !== plugin.id))}
              ><span aria-hidden="true" /></button>
            </div>
          ))}

          {dirty && (
            <div className="wx-save-dock wx-settings-save" role="region" aria-label="保存插件授权">
              <span className="wx-save-msg">插件授权已修改，尚未保存</span>
              <div className="wx-push-actions">
                <button type="button" className="dsh-weixin-button dsh-weixin-button-ghost dsh-weixin-button-sm"
                  disabled={pending} onClick={() => { setSelection(undefined); setError(''); setNotice('') }}>放弃</button>
                <button type="button" className="dsh-weixin-button dsh-weixin-button-primary dsh-weixin-button-sm"
                  disabled={pending} onClick={() => void save()}>
                  {pending ? '正在保存…' : '保存授权'}
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  )
}
