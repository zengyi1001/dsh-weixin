import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { formatRoleAttribution, showsRoleAttribution } from './role-attribution.js'

const DEFAULT_ROLE = 'default'
const NEW_ROLE = ''
const MAX_NAME_LENGTH = 32
const MAX_PROMPT_LENGTH = 8000

export const roleEn = {
  rolesTitle: 'Roles', rolesIntro: 'Each role has its own prompt, model, and chat history.',
  roleAdd: 'New role', roleList: 'Role to edit', roleActive: 'Current in Weixin', roleUnsaved: 'Draft',
  roleName: 'Role name', roleNameHint: 'For example, Writer',
  roleNameRequired: 'Enter a role name.', roleNameTaken: 'This name is already in use.',
  roleNameInvalid: 'Use 1 to 32 characters for the role name.',
  rolePrompt: 'System prompt', rolePromptHint: 'Describe how this role should respond.',
  rolePolish: 'Polish with AI', rolePolishCancel: 'Cancel', rolePolishing: 'Polishing the prompt…',
  rolePolishPreview: 'Suggested prompt', rolePolishApply: 'Use suggestion', rolePolishDismiss: 'Discard suggestion',
  rolePolishHint: 'Uses this role’s model. Save the role to keep the suggestion.',
  rolePolishFailed: 'Could not polish the prompt. Check the model settings or try again.',
  rolePolishEmpty: 'Enter a prompt to polish.', rolePolishUnchanged: 'The model returned the original prompt.',
  rolePolishIncomplete: 'The model returned no complete suggestion. Try a shorter prompt or another model.',
  rolePolishTooLong: 'The suggestion exceeds 8,000 characters. Try a shorter prompt.',
  rolePolishBusy: 'Too many polish requests are running. Try again shortly.', rolePolishTimeout: 'The request timed out. Try again.',
  roleReplyPreview: 'Weixin reply preview', roleReplySample: 'How can I help today?',
  roleModel: 'Model', roleDefaultModel: 'Follow DSH default', roleNoModels: 'Add models in DSH Settings.',
  roleTools: 'Tools', roleToolsHint: 'The connected Weixin account will ask you to approve each use.',
  roleWeather: 'Live weather', roleWeatherHint: 'Check current weather for a place.',
  roleWebSearch: 'Web search', roleWebSearchHint: 'Find current information on the web.',
  roleReasoning: 'Reasoning effort', roleDefaultReasoning: 'Follow the model default',
  roleUnavailable: 'Currently unavailable',
  roleModelUnavailable: 'This model is unavailable. Check DSH Settings.',
  roleReasoningUnavailable: 'This model does not support the selected reasoning effort.',
  roleModelCheck: 'Could not verify the model. Try again shortly.',
  roleMissing: 'This role could not be found.', roleSwitchUnavailable: 'Reconnect Weixin to change the current chat role.',
  roleSave: 'Save role', roleCreate: 'Create role', roleSaving: 'Saving…', roleSaved: 'Role saved.',
  roleDiscard: 'Discard changes',
  roleUse: 'Set for this Weixin chat', roleSwitching: 'Switching…', roleSwitched: 'Current chat role updated.',
  roleLoading: 'Loading roles…', roleFailed: 'Could not load or save roles.', roleRetry: 'Retry',
  roleCommands: 'Weixin commands', roleCommandList: 'List roles', roleCommandCurrent: 'Show current role',
  roleCommandUse: 'Switch roles', roleCommandExample: '/use role-name',
}

export type RoleLocaleKey = keyof typeof roleEn

export const roleZh: Record<RoleLocaleKey, string> = {
  rolesTitle: '角色管理', rolesIntro: '每个角色有自己的提示词、模型和对话历史。',
  roleAdd: '新增角色', roleList: '要编辑的角色', roleActive: '微信当前', roleUnsaved: '草稿',
  roleName: '角色名称', roleNameHint: '例如：写作',
  roleNameRequired: '请输入角色名称。', roleNameTaken: '这个角色名称已被使用。',
  roleNameInvalid: '请使用 1 到 32 个有效字符作为角色名称。',
  rolePrompt: '系统提示词', rolePromptHint: '写下这个角色应当如何回复。',
  rolePolish: 'AI 润色', rolePolishCancel: '取消润色', rolePolishing: '正在润色提示词…',
  rolePolishPreview: '润色建议', rolePolishApply: '采用建议', rolePolishDismiss: '舍弃建议',
  rolePolishHint: '使用此角色所选的模型，采用后仍需保存角色。',
  rolePolishFailed: '暂时无法润色提示词。请检查模型设置，或稍后重试。',
  rolePolishEmpty: '请先输入要润色的提示词。', rolePolishUnchanged: '模型返回的内容与原提示词一致。',
  rolePolishIncomplete: '模型没有返回完整的建议。可缩短提示词或换一个模型重试。',
  rolePolishTooLong: '润色建议超过 8000 个字符，请缩短提示词后重试。',
  rolePolishBusy: '正在处理的润色请求较多，请稍后重试。', rolePolishTimeout: '润色超时，请重试。',
  roleReplyPreview: '微信回复预览', roleReplySample: '今天想聊些什么？',
  roleModel: '模型', roleDefaultModel: '跟随 DSH 默认模型', roleNoModels: '在 DSH 设置中添加可用模型。',
  roleTools: '工具', roleToolsHint: '每次在微信中使用时，绑定账号都会请求你的确认。',
  roleWeather: '实时天气', roleWeatherHint: '查询指定地点的当前天气。',
  roleWebSearch: '网页搜索', roleWebSearchHint: '搜索网页以获取最新信息。',
  roleReasoning: '推理强度', roleDefaultReasoning: '跟随模型默认设置',
  roleUnavailable: '暂不可用',
  roleModelUnavailable: '所选模型不可用。请检查 DSH 的模型设置。',
  roleReasoningUnavailable: '这个模型不支持所选的推理强度。',
  roleModelCheck: '暂时无法验证所选模型，请稍后重试。',
  roleMissing: '找不到这个角色。', roleSwitchUnavailable: '请重新连接微信后再切换当前私聊角色。',
  roleSave: '保存角色', roleCreate: '创建角色', roleSaving: '正在保存…', roleSaved: '角色已保存。',
  roleDiscard: '放弃修改',
  roleUse: '设为当前私聊角色', roleSwitching: '正在切换…', roleSwitched: '已切换当前私聊角色。',
  roleLoading: '正在加载角色…', roleFailed: '无法加载或保存角色。', roleRetry: '重试',
  roleCommands: '微信指令', roleCommandList: '查看角色列表', roleCommandCurrent: '查看当前角色',
  roleCommandUse: '切换角色', roleCommandExample: '/use 角色名',
}

interface ModelSelection {
  provider: string
  model: string
  reasoningEffort?: string
}

interface ModelOption extends ModelSelection {
  providerLabel: string
  label: string
  reasoningEfforts: { id: string; label: string }[]
}

interface RoleDraft {
  name: string
  prompt: string
  model: ModelSelection | null
  tools?: readonly ('web-search' | 'weather')[]
}

interface Role extends RoleDraft { id: string }

interface RolesPage {
  roles: Role[]
  activeRoleId: string | null
  defaultModel: ModelSelection
  models: ModelOption[]
}

const emptyDraft: RoleDraft = { name: '', prompt: '', model: null, tools: [] }
const nameKey = (name: string): string => name.normalize('NFKC').trim().toLowerCase()
const modelKey = (model: ModelSelection | null): string => model ? JSON.stringify([model.provider, model.model]) : ''
const toolKey = (tools: RoleDraft['tools']): string => [...(tools ?? [])].sort().join(',')

function differs(draft: RoleDraft, role: Role): boolean {
  return draft.name !== role.name || draft.prompt !== role.prompt
    || modelKey(draft.model) !== modelKey(role.model)
    || draft.model?.reasoningEffort !== role.model?.reasoningEffort
    || toolKey(draft.tools) !== toolKey(role.tools)
}

interface PanelProps {
  connection: ConnectionHandle
  observedRoleId?: string
  t: (key: RoleLocaleKey) => string
}

type PolishState = { phase: 'loading' } | { phase: 'ready'; prompt: string }
  | { phase: 'error'; message: RoleLocaleKey } | { phase: 'unchanged' }

export function WeixinRolesPanel({ connection, observedRoleId, t }: PanelProps) {
  const headingId = useId()
  const nameInput = useRef<HTMLInputElement>(null)
  const promptInput = useRef<HTMLTextAreaElement>(null)
  const polishButton = useRef<HTMLButtonElement>(null)
  const polishPreview = useRef<HTMLDivElement>(null)
  const polishRequest = useRef<AbortController | null>(null)
  const rolePicker = useRef<HTMLSelectElement>(null)
  const focusNewRole = useRef(false)
  const controller = useRef<AbortController | null>(null)
  const [page, setPage] = useState<RolesPage | null>(null)
  const [selectedId, setSelectedId] = useState(DEFAULT_ROLE)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, RoleDraft>>({})
  const [retry, setRetry] = useState(0)
  const [pending, setPending] = useState<'save' | 'switch' | null>(null)
  const [error, setError] = useState<RoleLocaleKey | null>(null)
  const [notice, setNotice] = useState<RoleLocaleKey | null>(null)
  const [nameTouched, setNameTouched] = useState(false)
  const [polish, setPolish] = useState<PolishState | null>(null)

  useEffect(() => {
    const abort = new AbortController()
    controller.current = abort
    polishRequest.current = null
    setPolish(null)
    setError(null)
    void connection.rpc.call('/api', 'dsh-weixin/settings', {}, abort.signal).then(result => {
      if (abort.signal.aborted) return
      if (!result.ok || !isRolesPage(result.value)) {
        setError(result.ok ? 'roleFailed' : roleError(result.error?.code))
        return
      }
      const settings = result.value
      setPage(settings)
      setActiveId(settings.activeRoleId)
      setSelectedId(settings.activeRoleId ?? DEFAULT_ROLE)
    }).catch(() => { if (!abort.signal.aborted) setError('roleFailed') })
    return () => abort.abort()
  }, [connection, retry])

  useEffect(() => {
    if (observedRoleId !== undefined) setActiveId(observedRoleId)
  }, [observedRoleId])

  useEffect(() => {
    if (polish?.phase === 'ready' && document.activeElement === polishButton.current) polishPreview.current?.focus()
  }, [polish])

  useEffect(() => {
    if (selectedId === NEW_ROLE && focusNewRole.current) {
      focusNewRole.current = false
      nameInput.current?.focus({ preventScroll: true })
    }
  }, [selectedId, page?.roles])

  const selectedRole = page?.roles.find(role => role.id === selectedId)
  const currentRole = page?.roles.find(role => role.id === activeId)
  const draft = drafts[selectedId] ?? selectedRole ?? emptyDraft
  const selectedModel = page?.models.find(model => modelKey(model) === modelKey(draft.model))
  const defaultModel = page?.models.find(model => modelKey(model) === modelKey(page.defaultModel))
  const normalizedName = nameKey(draft.name)
  const nameError = !normalizedName ? 'roleNameRequired' : page?.roles.some(role =>
    role.id !== selectedId && nameKey(role.name) === normalizedName) ? 'roleNameTaken' : undefined
  const dirty = selectedRole === undefined || differs(draft, selectedRole)
  const previewRole = { ...draft, id: selectedId, name: draft.name.normalize('NFKC').trim() }
  const replySample = previewRole.name && showsRoleAttribution(previewRole, page?.roles.length ?? 0)
    ? formatRoleAttribution(previewRole.name, t('roleReplySample')) : t('roleReplySample')

  function select(id: string): void {
    resetPolish()
    setSelectedId(id)
    setNameTouched(false)
    setError(null)
    setNotice(null)
  }

  function addRole(): void {
    if (selectedId === NEW_ROLE) {
      nameInput.current?.focus()
      return
    }
    focusNewRole.current = true
    select(NEW_ROLE)
  }

  function change(patch: Partial<RoleDraft>): void {
    resetPolish()
    setDrafts(value => ({ ...value, [selectedId]: { ...draft, ...patch } }))
    setError(null)
    setNotice(null)
  }

  function clearDraft(id: string): void {
    setDrafts(value => Object.fromEntries(Object.entries(value).filter(([key]) => key !== id)))
  }

  function resetPolish(): void {
    polishRequest.current?.abort()
    polishRequest.current = null
    setPolish(null)
  }

  async function polishPrompt(): Promise<void> {
    const panelSignal = controller.current?.signal
    if (!panelSignal || panelSignal.aborted || polishRequest.current || pending || !draft.prompt.trim()) return
    const abort = new AbortController()
    const signal = AbortSignal.any([panelSignal, abort.signal])
    polishRequest.current = abort
    setPolish({ phase: 'loading' })
    try {
      const result = await connection.rpc.call('/api', 'dsh-weixin/role-polish', {
        name: draft.name, prompt: draft.prompt, model: draft.model,
      }, signal)
      if (signal.aborted) return
      const suggestion = result.ok && typeof result.value === 'object' && result.value !== null && 'prompt' in result.value
        ? result.value.prompt : undefined
      if (typeof suggestion === 'string' && suggestion.trim() && suggestion.length <= MAX_PROMPT_LENGTH) {
        setPolish(suggestion.trim() === draft.prompt.trim() ? { phase: 'unchanged' } : { phase: 'ready', prompt: suggestion })
      } else {
        const message = result.ok ? 'rolePolishFailed' : roleErrors.get(result.error?.code ?? '') ?? 'rolePolishFailed'
        setPolish({ phase: 'error', message })
      }
    } catch {
      if (!signal.aborted) setPolish({ phase: 'error', message: 'rolePolishFailed' })
    } finally {
      if (polishRequest.current === abort) polishRequest.current = null
    }
  }

  async function save(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (nameError) {
      setNameTouched(true)
      nameInput.current?.focus()
      return
    }
    const signal = controller.current?.signal
    if (!signal || pending || polishRequest.current) return
    resetPolish()
    setPending('save')
    setError(null)
    setNotice(null)
    try {
      const result = await connection.rpc.call('/api', 'dsh-weixin/settings-save', {
        ...(selectedRole ? { id: selectedRole.id } : {}),
        name: draft.name, prompt: draft.prompt, model: draft.model, tools: [...(draft.tools ?? [])],
      }, signal)
      if (signal.aborted) return
      if (!result.ok || !isRole(result.value)) {
        setError(result.ok ? 'roleFailed' : roleError(result.error?.code))
        return
      }
      const saved = result.value
      setPage(value => value && ({ ...value, roles: selectedRole
        ? value.roles.map(role => role.id === saved.id ? saved : role)
        : [...value.roles, saved] }))
      clearDraft(selectedId)
      select(saved.id)
      setNotice('roleSaved')
    } catch {
      if (!signal.aborted) setError('roleFailed')
    } finally {
      if (!signal.aborted) setPending(null)
    }
  }

  async function activate(): Promise<void> {
    const signal = controller.current?.signal
    if (!signal || !selectedRole || pending || polishRequest.current) return
    setPending('switch')
    setError(null)
    setNotice(null)
    try {
      const result = await connection.rpc.call('/api', 'dsh-weixin/role-use', { roleId: selectedRole.id }, signal)
      if (signal.aborted) return
      if (!result.ok) {
        setError(roleError(result.error?.code))
        return
      }
      setActiveId(selectedRole.id)
      setNotice('roleSwitched')
      requestAnimationFrame(() => rolePicker.current?.focus({ preventScroll: true }))
    } catch {
      if (!signal.aborted) setError('roleFailed')
    } finally {
      if (!signal.aborted) setPending(null)
    }
  }

  return (
    <section className="dsh-weixin-roles" aria-label={t('rolesTitle')}>
      <style>{roleStyles}</style>
      <header className="dswx-role-heading">
        <p>{t('rolesIntro')}</p>
        {page && <button type="button" className="dsh-weixin-button" disabled={pending !== null}
          onClick={addRole}><span aria-hidden="true">＋</span>{t('roleAdd')}</button>}
      </header>
      {page ? (
        <>
          <div className="dswx-role-workspace">
            <form className="dswx-role-editor" aria-label={selectedRole?.name ?? t('roleAdd')} onSubmit={save}>
              <div className="dswx-role-editor-heading">
                <label className="dswx-role-picker">
                  {t('roleList')}
                  <select ref={rolePicker} value={selectedId} disabled={pending !== null} onChange={event => select(event.currentTarget.value)}>
                    {page.roles.map(role => {
                      const hasDraft = drafts[role.id] !== undefined && differs(drafts[role.id], role)
                      return <option key={role.id} value={role.id}>
                        {role.name}{role.id === activeId ? ` · ${t('roleActive')}` : ''}{hasDraft ? ` · ${t('roleUnsaved')}` : ''}
                      </option>
                    })}
                    {(selectedId === NEW_ROLE || drafts[NEW_ROLE]) && <option value={NEW_ROLE}>
                      {drafts[NEW_ROLE]?.name.trim() || t('roleAdd')} · {t('roleUnsaved')}
                    </option>}
                  </select>
                </label>
                {currentRole && (
                  <p className="dswx-role-current" role="status">
                    <span>{t('roleActive')}</span> <strong>{currentRole.name}</strong>
                  </p>
                )}
              </div>
              <div className="dswx-role-identity">
                <div>
                  <label>
                    {t('roleName')}
                    <input ref={nameInput} value={draft.name} maxLength={MAX_NAME_LENGTH} disabled={pending !== null}
                      aria-invalid={nameTouched && Boolean(nameError)}
                      aria-describedby={nameTouched && nameError ? headingId + '-name-error' : undefined}
                      placeholder={t('roleNameHint')} onBlur={() => setNameTouched(true)}
                      onChange={event => change({ name: event.currentTarget.value })} />
                  </label>
                  {nameTouched && nameError && <p role="alert" className="dswx-role-error" id={headingId + '-name-error'}>{t(nameError)}</p>}
                </div>
                <figure className="dswx-role-reply">
                  <figcaption>{t('roleReplyPreview')}</figcaption>
                  <p>{replySample}</p>
                </figure>
              </div>
              <div className="dswx-role-prompt">
                <div className="dswx-role-prompt-heading">
                  <label htmlFor={headingId + '-prompt'}>{t('rolePrompt')}</label>
                  <button ref={polishButton} type="button" className="dsh-weixin-button dsh-weixin-button-quiet dswx-role-polish"
                    disabled={pending !== null || !draft.prompt.trim()}
                    onClick={polish?.phase === 'loading' ? resetPolish : () => { void polishPrompt() }}>
                    {t(polish?.phase === 'loading' ? 'rolePolishCancel' : 'rolePolish')}
                  </button>
                </div>
                <textarea id={headingId + '-prompt'} ref={promptInput}
                  value={draft.prompt} maxLength={MAX_PROMPT_LENGTH} disabled={pending !== null}
                  aria-describedby={headingId + '-count'} placeholder={t('rolePromptHint')}
                  onChange={event => change({ prompt: event.currentTarget.value })} />
                <p className="dswx-role-count" id={headingId + '-count'}>{draft.prompt.length} / {MAX_PROMPT_LENGTH}</p>
                {polish?.phase === 'loading' && <p role="status">{t('rolePolishing')}</p>}
                {polish?.phase === 'unchanged' && <p role="status">{t('rolePolishUnchanged')}</p>}
                {polish?.phase === 'error' && <p role="alert" className="dswx-role-error">{t(polish.message)}</p>}
                {polish?.phase === 'ready' && (
                  <div className="dswx-role-suggestion" ref={polishPreview} tabIndex={-1} role="group"
                    aria-labelledby={headingId + '-polish-title'}>
                    <strong id={headingId + '-polish-title'}>{t('rolePolishPreview')}</strong>
                    <div className="dswx-role-suggestion-text" role="region" tabIndex={0}
                      aria-labelledby={headingId + '-polish-title'}>{polish.prompt}</div>
                    <small>{t('rolePolishHint')}</small>
                    <div className="dswx-role-actions">
                      <button type="button" className="dsh-weixin-button" onClick={() => {
                        change({ prompt: polish.prompt })
                        promptInput.current?.focus({ preventScroll: true })
                      }}>{t('rolePolishApply')}</button>
                      <button type="button" className="dsh-weixin-button dsh-weixin-button-quiet" onClick={() => {
                        resetPolish()
                        polishButton.current?.focus({ preventScroll: true })
                      }}>{t('rolePolishDismiss')}</button>
                    </div>
                  </div>
                )}
              </div>
              <div className="dswx-role-model-fields">
                <label>
                  {t('roleModel')}
                  <select value={modelKey(draft.model)} disabled={pending !== null} onChange={event => {
                    const entry = page.models.find(model => modelKey(model) === event.currentTarget.value)
                    change({ model: entry ? { provider: entry.provider, model: entry.model } : null })
                  }}>
                    <option value="">{t('roleDefaultModel')}{defaultModel ? ` (${defaultModel.label})` : ''}</option>
                    {draft.model && !selectedModel && <option value={modelKey(draft.model)}>
                      {draft.model.model} ({t('roleUnavailable')})
                    </option>}
                    {page.models.map(model => <option key={modelKey(model)} value={modelKey(model)}>
                      {model.providerLabel} · {model.label}
                    </option>)}
                  </select>
                  {page.models.length === 0 && <small>{t('roleNoModels')}</small>}
                </label>
                {draft.model && (selectedModel?.reasoningEfforts.length || draft.model.reasoningEffort) ? (
                  <label>
                    {t('roleReasoning')}
                    <select value={draft.model.reasoningEffort ?? ''} disabled={pending !== null} onChange={event => {
                      const value = event.currentTarget.value
                      if (draft.model) change({ model: { provider: draft.model.provider, model: draft.model.model,
                        ...(value ? { reasoningEffort: value } : {}) } })
                    }}>
                      <option value="">{t('roleDefaultReasoning')}</option>
                      {draft.model.reasoningEffort && !selectedModel?.reasoningEfforts.some(effort => effort.id === draft.model?.reasoningEffort) && (
                        <option value={draft.model.reasoningEffort}>{draft.model.reasoningEffort} ({t('roleUnavailable')})</option>
                      )}
                      {selectedModel?.reasoningEfforts.map(effort => <option key={effort.id} value={effort.id}>{effort.label}</option>)}
                    </select>
                  </label>
                ) : null}
              </div>
              <fieldset className="dswx-role-tools" disabled={pending !== null}>
                <legend>{t('roleTools')}</legend>
                <p className="dswx-role-tools-hint">{t('roleToolsHint')}</p>
                <div className="dswx-role-tool-list">
                  {([
                    ['weather', 'roleWeather', 'roleWeatherHint'],
                    ['web-search', 'roleWebSearch', 'roleWebSearchHint'],
                  ] as const).map(([tool, title, hint]) => {
                    const checked = (draft.tools ?? []).includes(tool)
                    const inputId = `${headingId}-tool-${tool}`
                    const hintId = `${inputId}-hint`
                    return <label className="dswx-role-tool-row" key={tool} htmlFor={inputId}>
                      <span className="dswx-role-tool-copy">
                        <strong>{t(title)}</strong>
                        <small id={hintId}>{t(hint)}</small>
                      </span>
                      <input id={inputId} type="checkbox" role="switch" checked={checked}
                        aria-label={t(title)} aria-describedby={hintId}
                        onChange={event => {
                          const tools = new Set(draft.tools ?? [])
                          if (event.currentTarget.checked) tools.add(tool)
                          else tools.delete(tool)
                          change({ tools: [...tools] })
                        }} />
                    </label>
                  })}
                </div>
              </fieldset>
              {error && <p role="alert" className="dswx-role-error">{t(error)}</p>}
              {notice && <p role="status">{t(notice)}</p>}
              <div className="dswx-role-actions">
                <button type="submit" className="dsh-weixin-button dsh-weixin-button-primary" disabled={pending !== null || polish?.phase === 'loading' || !dirty}>
                  {t(pending === 'save' ? 'roleSaving' : selectedRole ? 'roleSave' : 'roleCreate')}
                </button>
                {!dirty && selectedRole && activeId !== null && selectedRole.id !== activeId && (
                  <button type="button" className="dsh-weixin-button" disabled={pending !== null || polish?.phase === 'loading'} onClick={() => { void activate() }}>
                    {t(pending === 'switch' ? 'roleSwitching' : 'roleUse')}
                  </button>
                )}
                {dirty && <button type="button" className="dsh-weixin-button dsh-weixin-button-quiet" disabled={pending !== null}
                  onClick={() => {
                    clearDraft(selectedId)
                    select(selectedRole?.id ?? activeId ?? DEFAULT_ROLE)
                    rolePicker.current?.focus({ preventScroll: true })
                  }}>
                  {t('roleDiscard')}
                </button>}
              </div>
            </form>
          </div>
          <dl className="dswx-role-commands" aria-label={t('roleCommands')}>
            <div><dt><code>/roles</code></dt><dd>{t('roleCommandList')}</dd></div>
            <div><dt><code>/role</code></dt><dd>{t('roleCommandCurrent')}</dd></div>
            <div><dt><code>{t('roleCommandExample')}</code></dt><dd>{t('roleCommandUse')}</dd></div>
          </dl>
        </>
      ) : error === null ? <p role="status">{t('roleLoading')}</p> : (
        <div><p role="alert" className="dswx-role-error">{t(error)}</p>
          <button type="button" className="dsh-weixin-button" onClick={() => setRetry(value => value + 1)}>{t('roleRetry')}</button>
        </div>
      )}
    </section>
  )
}

const roleErrors = new Map<string, RoleLocaleKey>([
  ['dsh-weixin/settings-name-invalid', 'roleNameInvalid'],
  ['dsh-weixin/settings-name-taken', 'roleNameTaken'],
  ['dsh-weixin/settings-role-missing', 'roleMissing'],
  ['dsh-weixin/settings-model-unavailable', 'roleModelUnavailable'],
  ['dsh-weixin/settings-reasoning-unavailable', 'roleReasoningUnavailable'],
  ['dsh-weixin/settings-model-check', 'roleModelCheck'],
  ['dsh-weixin/settings-switch-unavailable', 'roleSwitchUnavailable'],
  ['dsh-weixin/settings-prompt-empty', 'rolePolishEmpty'],
  ['dsh-weixin/settings-polish-empty', 'rolePolishIncomplete'],
  ['dsh-weixin/settings-polish-too-long', 'rolePolishTooLong'],
  ['dsh-weixin/settings-polish-busy', 'rolePolishBusy'],
  ['dsh-weixin/settings-polish-timeout', 'rolePolishTimeout'],
])

function roleError(code: string | undefined): RoleLocaleKey {
  return code ? roleErrors.get(code) ?? 'roleFailed' : 'roleFailed'
}

function isModel(value: unknown): value is ModelSelection {
  if (!value || typeof value !== 'object') return false
  const model = value as Partial<ModelSelection>
  return typeof model.provider === 'string' && typeof model.model === 'string'
    && (model.reasoningEffort === undefined || typeof model.reasoningEffort === 'string')
}

function isRole(value: unknown): value is Role {
  if (!value || typeof value !== 'object') return false
  const role = value as Partial<Role>
  return typeof role.id === 'string' && typeof role.name === 'string'
    && typeof role.prompt === 'string' && (role.model === null || isModel(role.model))
    && (role.tools === undefined || (Array.isArray(role.tools)
      && role.tools.every(tool => tool === 'web-search' || tool === 'weather')))
}

function isModelOption(value: unknown): value is ModelOption {
  if (!isModel(value)) return false
  const entry = value as Partial<ModelOption>
  return typeof entry.label === 'string' && typeof entry.providerLabel === 'string'
    && Array.isArray(entry.reasoningEfforts) && entry.reasoningEfforts.every(effort =>
      effort && typeof effort.id === 'string' && typeof effort.label === 'string')
}

function isRolesPage(value: unknown): value is RolesPage {
  if (!value || typeof value !== 'object') return false
  const page = value as Partial<RolesPage>
  return Array.isArray(page.roles) && page.roles.every(isRole) && page.roles.some(role => role.id === DEFAULT_ROLE)
    && (page.activeRoleId === null || page.roles.some(role => role.id === page.activeRoleId))
    && isModel(page.defaultModel) && Array.isArray(page.models) && page.models.every(isModelOption)
}

const roleStyles = `
  .dsh-weixin-roles {
    --role-border: var(--dsw-alias-border-l2, #e5e7eb);
    --role-muted: var(--dsw-alias-label-secondary, #606872);
    --role-surface: var(--dsw-alias-bg-layer-1, #fff);
    --role-rail: var(--dsw-alias-card-fill, #f6f7f9);
    --role-accent: var(--dsw-alias-state-business-primary, #4d6bfe);
  }
  .dsh-weixin-roles p { margin: 0; }
  .dswx-role-heading { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 14px; }
  .dswx-role-heading p { color: var(--role-muted); font-size: 13px; line-height: 1.5; }
  .dswx-role-heading button { flex: none; gap: 5px; }
  .dswx-role-workspace { min-width: 0; border: 1px solid var(--role-border); border-radius: 14px; background: var(--role-surface); overflow: hidden; }
  .dswx-role-editor { display: grid; align-content: start; gap: 13px; min-width: 0; padding: clamp(16px, 3vw, 24px); }
  .dswx-role-editor-heading { display: flex; align-items: end; justify-content: space-between; flex-wrap: wrap; gap: 10px 18px; padding-bottom: 13px; border-bottom: 1px solid var(--role-border); }
  .dswx-role-picker { flex: 1 1 240px; max-width: 420px; }
  .dsh-weixin-roles .dswx-role-current {
    display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap;
    max-width: 100%; margin-bottom: 6px; color: var(--role-muted); font-size: 12px;
  }
  .dswx-role-current strong { color: var(--dsw-alias-label-primary, #1f2329); overflow-wrap: anywhere; }
  .dswx-role-identity { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 230px), 1fr)); gap: 12px 20px; }
  .dswx-role-reply { display: grid; align-content: start; gap: 6px; min-width: 0; margin: 0; }
  .dswx-role-reply figcaption { color: var(--role-muted); font-size: 12px; }
  .dswx-role-reply p { width: fit-content; max-width: 100%; padding: 8px 12px; border-radius: 3px 12px 12px 12px; background: var(--role-rail); white-space: pre-wrap; overflow-wrap: anywhere; font-size: 13px; line-height: 1.4; }
  .dswx-role-prompt { display: grid; gap: 6px; min-width: 0; }
  .dswx-role-prompt-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .dsh-weixin-panel .dswx-role-prompt .dswx-role-polish { color: var(--role-accent); }
  .dswx-role-suggestion { display: grid; gap: 8px; min-width: 0; margin-top: 4px; border: 1px solid var(--role-border); border-inline-start: 2px solid var(--role-accent); border-radius: 8px; padding: 12px 14px; background: var(--role-rail); font-size: 13px; }
  .dswx-role-suggestion-text { max-height: 240px; overflow-y: auto; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.6; }
  .dswx-role-suggestion:focus-visible, .dswx-role-suggestion-text:focus-visible { outline: 2px solid var(--role-accent); outline-offset: 2px; }
  .dswx-role-editor label { display: grid; gap: 6px; min-width: 0; font-size: 13px; font-weight: 600; }
  .dswx-role-editor :is(input, textarea, select) { width: 100%; min-width: 0; min-height: 44px; padding: 8px 10px; border: 1px solid var(--role-border); border-radius: 8px; color: inherit; background: var(--role-surface); font: inherit; font-weight: 400; }
  .dswx-role-editor textarea { min-height: 120px; line-height: 1.5; resize: vertical; }
  .dswx-role-editor :is(input, textarea)::placeholder { color: var(--role-muted); opacity: 1; }
  .dswx-role-editor :is(input, textarea, select):focus-visible { outline: 2px solid var(--role-accent); outline-offset: 2px; }
  .dswx-role-editor [aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary, #c62828); }
  .dswx-role-editor small, .dswx-role-count { color: var(--role-muted); font-size: 12px; font-weight: 400; }
  .dsh-weixin-roles .dswx-role-count { text-align: end; }
  .dswx-role-model-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr)); gap: 10px; }
  .dswx-role-tools { display: grid; gap: 8px; min-width: 0; margin: 0; padding: 0; border: 0; }
  .dswx-role-tools legend { padding: 0; font-size: 13px; font-weight: 600; }
  .dswx-role-tools-hint { color: var(--role-muted); font-size: 12px; line-height: 1.45; }
  .dswx-role-tool-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 245px), 1fr)); gap: 8px; }
  .dswx-role-editor .dswx-role-tool-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-width: 0; padding: 10px 12px; border: 1px solid var(--role-border); border-radius: 9px; background: var(--role-surface); cursor: pointer; }
  .dswx-role-tool-copy { display: grid; gap: 3px; min-width: 0; }
  .dswx-role-editor .dswx-role-tool-copy strong { font-size: 13px; font-weight: 600; }
  .dswx-role-editor .dswx-role-tool-copy small { line-height: 1.4; }
  .dswx-role-editor .dswx-role-tool-row input[type="checkbox"] { appearance: none; position: relative; flex: none; width: 38px; min-width: 38px; min-height: 22px; height: 22px; padding: 0; border: 0; border-radius: 999px; background: var(--role-border); cursor: pointer; transition: background-color 140ms ease; }
  .dswx-role-editor .dswx-role-tool-row input[type="checkbox"]::before { content: ''; position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px #0003; transition: transform 140ms ease; }
  .dswx-role-editor .dswx-role-tool-row input[type="checkbox"]:checked { background: var(--role-accent); }
  .dswx-role-editor .dswx-role-tool-row input[type="checkbox"]:checked::before { transform: translateX(16px); }
  .dswx-role-editor .dswx-role-tool-row input[type="checkbox"]:focus-visible { outline: 2px solid var(--role-accent); outline-offset: 3px; }
  .dswx-role-editor .dswx-role-tool-row input[type="checkbox"]:disabled { cursor: not-allowed; opacity: .6; }
  @media (prefers-reduced-motion: reduce) { .dswx-role-editor .dswx-role-tool-row input[type="checkbox"], .dswx-role-editor .dswx-role-tool-row input[type="checkbox"]::before { transition: none; } }
  .dswx-role-error { color: var(--dsw-alias-state-error-primary, #c62828); font-size: 13px; }
  .dswx-role-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 4px; }
  .dswx-role-commands { display: flex; flex-wrap: wrap; gap: 10px 22px; margin: 14px 0 0; font-size: 12px; color: var(--role-muted); }
  .dswx-role-commands div { display: flex; align-items: center; gap: 7px; }
  .dswx-role-commands dt { padding: 1px 5px; border-radius: 4px; background: var(--role-rail); color: var(--dsw-alias-label-primary, #1f2329); }
  .dswx-role-commands dd { margin: 0; }
`
