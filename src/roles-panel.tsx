import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'

const DEFAULT_ROLE = 'default'
const NEW_ROLE = ''
const MAX_NAME_LENGTH = 32
const MAX_PROMPT_LENGTH = 8000

export const roleEn = {
  rolesTitle: 'Roles', rolesIntro: 'Each role has its own prompt, model, and chat history.',
  roleAdd: 'New role', roleList: 'Role list', roleBuiltIn: 'Built-in', roleActive: 'Current',
  roleName: 'Role name', roleNameHint: 'For example, Writer',
  roleNameRequired: 'Enter a role name.', roleNameTaken: 'This name is already in use.',
  roleNameInvalid: 'Use 1 to 32 characters for the role name.',
  rolePrompt: 'System prompt', rolePromptHint: 'Describe how this role should respond.',
  roleModel: 'Model', roleDefaultModel: 'Follow DSH default', roleNoModels: 'Add models in DSH Settings.',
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
  roleAdd: '新增角色', roleList: '角色列表', roleBuiltIn: '内置', roleActive: '当前',
  roleName: '角色名称', roleNameHint: '例如：写作',
  roleNameRequired: '请输入角色名称。', roleNameTaken: '这个角色名称已被使用。',
  roleNameInvalid: '请使用 1 到 32 个有效字符作为角色名称。',
  rolePrompt: '系统提示词', rolePromptHint: '写下这个角色应当如何回复。',
  roleModel: '模型', roleDefaultModel: '跟随 DSH 默认模型', roleNoModels: '在 DSH 设置中添加可用模型。',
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
}

interface Role extends RoleDraft { id: string }

interface RolesPage {
  roles: Role[]
  activeRoleId: string | null
  defaultModel: ModelSelection
  models: ModelOption[]
}

const emptyDraft: RoleDraft = { name: '', prompt: '', model: null }
const nameKey = (name: string): string => name.normalize('NFKC').trim().toLowerCase()
const modelKey = (model: ModelSelection | null): string => model ? JSON.stringify([model.provider, model.model]) : ''

interface PanelProps {
  connection: ConnectionHandle
  observedRoleId?: string
  t: (key: RoleLocaleKey) => string
}

export function WeixinRolesPanel({ connection, observedRoleId, t }: PanelProps) {
  const headingId = useId()
  const nameInput = useRef<HTMLInputElement>(null)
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

  useEffect(() => {
    const abort = new AbortController()
    controller.current = abort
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
    if (selectedId === NEW_ROLE) nameInput.current?.focus()
  }, [selectedId])

  const selectedRole = page?.roles.find(role => role.id === selectedId)
  const draft = drafts[selectedId] ?? selectedRole ?? emptyDraft
  const selectedModel = page?.models.find(model => modelKey(model) === modelKey(draft.model))
  const defaultModel = page?.models.find(model => modelKey(model) === modelKey(page.defaultModel))
  const normalizedName = nameKey(draft.name)
  const nameError = !normalizedName ? 'roleNameRequired' : page?.roles.some(role =>
    role.id !== selectedId && nameKey(role.name) === normalizedName) ? 'roleNameTaken' : undefined
  const dirty = selectedRole === undefined
    || draft.name !== selectedRole.name || draft.prompt !== selectedRole.prompt
    || modelKey(draft.model) !== modelKey(selectedRole.model)
    || draft.model?.reasoningEffort !== selectedRole.model?.reasoningEffort

  function select(id: string): void {
    setSelectedId(id)
    setNameTouched(false)
    setError(null)
    setNotice(null)
  }

  function change(patch: Partial<RoleDraft>): void {
    setDrafts(value => ({ ...value, [selectedId]: { ...draft, ...patch } }))
    setError(null)
    setNotice(null)
  }

  function clearDraft(id: string): void {
    setDrafts(value => Object.fromEntries(Object.entries(value).filter(([key]) => key !== id)))
  }

  async function save(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (nameError) {
      setNameTouched(true)
      nameInput.current?.focus()
      return
    }
    const signal = controller.current?.signal
    if (!signal || pending) return
    setPending('save')
    setError(null)
    setNotice(null)
    try {
      const result = await connection.rpc.call('/api', 'dsh-weixin/settings-save', {
        ...(selectedRole ? { id: selectedRole.id } : {}),
        name: draft.name, prompt: draft.prompt, model: draft.model,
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
    if (!signal || !selectedRole || pending) return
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
    } catch {
      if (!signal.aborted) setError('roleFailed')
    } finally {
      if (!signal.aborted) setPending(null)
    }
  }

  return (
    <section className="dsh-weixin-roles" aria-labelledby={headingId}>
      <style>{roleStyles}</style>
      <header className="dswx-role-heading">
        <div>
          <h2 id={headingId}>{t('rolesTitle')}</h2>
          <p>{t('rolesIntro')}</p>
        </div>
        {page && <button type="button" className="dsh-weixin-button" disabled={pending !== null}
          onClick={() => select(NEW_ROLE)}><span aria-hidden="true">＋</span>{t('roleAdd')}</button>}
      </header>
      {page ? (
        <>
          <div className="dswx-role-layout">
            <nav aria-label={t('roleList')} className="dswx-role-list">
              {page.roles.map(role => (
                <button key={role.id} type="button" aria-current={selectedId === role.id || undefined}
                  disabled={pending !== null} onClick={() => select(role.id)}>
                  <span>{role.name}{role.id === DEFAULT_ROLE && <small>{t('roleBuiltIn')}</small>}</span>
                  {role.id === activeId && <strong>{t('roleActive')}</strong>}
                </button>
              ))}
              {selectedId === NEW_ROLE && <span className="dswx-role-new">{t('roleAdd')}</span>}
            </nav>
            <form className="dswx-role-editor" aria-label={selectedRole?.name ?? t('roleAdd')} onSubmit={save}>
              <label>
                {t('roleName')}
                <input ref={nameInput} value={draft.name} maxLength={MAX_NAME_LENGTH} disabled={pending !== null}
                  aria-invalid={nameTouched && Boolean(nameError)}
                  aria-describedby={nameTouched && nameError ? headingId + '-name-error' : undefined}
                  placeholder={t('roleNameHint')} onBlur={() => setNameTouched(true)}
                  onChange={event => change({ name: event.currentTarget.value })} />
              </label>
              {nameTouched && nameError && <p role="alert" className="dswx-role-error" id={headingId + '-name-error'}>{t(nameError)}</p>}
              <label>
                {t('rolePrompt')}
                <textarea value={draft.prompt} maxLength={MAX_PROMPT_LENGTH} disabled={pending !== null}
                  aria-describedby={headingId + '-count'} placeholder={t('rolePromptHint')}
                  onChange={event => change({ prompt: event.currentTarget.value })} />
              </label>
              <p className="dswx-role-count" id={headingId + '-count'}>{draft.prompt.length} / {MAX_PROMPT_LENGTH}</p>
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
              {error && <p role="alert" className="dswx-role-error">{t(error)}</p>}
              {notice && <p role="status">{t(notice)}</p>}
              <div className="dswx-role-actions">
                <button type="submit" className="dsh-weixin-button dsh-weixin-button-primary" disabled={pending !== null || !dirty}>
                  {t(pending === 'save' ? 'roleSaving' : selectedRole ? 'roleSave' : 'roleCreate')}
                </button>
                {!dirty && selectedRole && activeId !== null && selectedRole.id !== activeId && (
                  <button type="button" className="dsh-weixin-button" disabled={pending !== null} onClick={() => { void activate() }}>
                    {t(pending === 'switch' ? 'roleSwitching' : 'roleUse')}
                  </button>
                )}
                {dirty && <button type="button" className="dsh-weixin-button dsh-weixin-button-quiet" disabled={pending !== null}
                  onClick={() => { clearDraft(selectedId); select(selectedRole?.id ?? activeId ?? DEFAULT_ROLE) }}>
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
    container-type: inline-size;
  }
  .dsh-weixin-roles h2 { margin: 0; font-size: 20px; line-height: 1.35; }
  .dsh-weixin-roles p { margin: 0; }
  .dswx-role-heading { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 14px; }
  .dswx-role-heading p { margin-top: 4px; color: var(--role-muted); font-size: 13px; line-height: 1.5; }
  .dswx-role-heading button { flex: none; gap: 5px; }
  .dswx-role-layout { display: grid; grid-template-columns: minmax(168px, 0.75fr) minmax(0, 2.25fr); border: 1px solid var(--role-border); border-radius: 14px; background: var(--role-surface); overflow: clip; }
  .dswx-role-list { display: flex; flex-direction: column; gap: 4px; padding: 10px; min-width: 0; background: var(--role-rail); border-inline-end: 1px solid var(--role-border); }
  .dswx-role-list button, .dswx-role-new { min-height: 44px; padding: 7px 10px; border: 1px solid transparent; border-radius: 9px; color: inherit; font: inherit; line-height: 1.35; text-align: start; }
  .dswx-role-list button { display: flex; align-items: center; justify-content: space-between; gap: 7px; width: 100%; background: transparent; cursor: pointer; }
  .dswx-role-list button span { min-width: 0; overflow-wrap: anywhere; }
  .dswx-role-list button:hover:not(:disabled), .dswx-role-list button[aria-current], .dswx-role-new { background: var(--role-surface); border-color: var(--role-border); }
  .dswx-role-list button[aria-current], .dswx-role-new { font-weight: 600; box-shadow: inset 2px 0 var(--role-accent); }
  .dswx-role-list small { display: block; margin-top: 2px; color: var(--role-muted); font-size: 12px; font-weight: 400; }
  .dswx-role-list strong { flex: none; color: var(--role-muted); font-size: 12px; font-weight: 500; }
  .dswx-role-new { display: flex; align-items: center; }
  .dswx-role-editor { display: grid; align-content: start; gap: 13px; min-width: 0; padding: clamp(16px, 3vw, 24px); }
  .dswx-role-editor label { display: grid; gap: 6px; min-width: 0; font-size: 13px; font-weight: 600; }
  .dswx-role-editor :is(input, textarea, select) { width: 100%; min-width: 0; min-height: 44px; padding: 8px 10px; border: 1px solid var(--role-border); border-radius: 8px; color: inherit; background: var(--role-surface); font: inherit; font-weight: 400; }
  .dswx-role-editor textarea { min-height: 120px; line-height: 1.5; resize: vertical; }
  .dswx-role-editor :is(input, textarea)::placeholder { color: var(--role-muted); opacity: 1; }
  .dswx-role-editor :is(input, textarea, select):focus-visible, .dswx-role-list button:focus-visible { outline: 2px solid var(--role-accent); outline-offset: 2px; }
  .dswx-role-editor [aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary, #c62828); }
  .dswx-role-editor small, .dswx-role-count { color: var(--role-muted); font-size: 12px; font-weight: 400; }
  .dsh-weixin-roles .dswx-role-count { margin-top: -7px; text-align: end; }
  .dswx-role-model-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr)); gap: 10px; }
  .dswx-role-error { color: var(--dsw-alias-state-error-primary, #c62828); font-size: 13px; }
  .dswx-role-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 4px; }
  .dswx-role-commands { display: flex; flex-wrap: wrap; gap: 10px 22px; margin: 14px 0 0; font-size: 12px; color: var(--role-muted); }
  .dswx-role-commands div { display: flex; align-items: center; gap: 7px; }
  .dswx-role-commands dt { padding: 1px 5px; border-radius: 4px; background: var(--role-rail); color: var(--dsw-alias-label-primary, #1f2329); }
  .dswx-role-commands dd { margin: 0; }
  @container (max-width: 580px) {
    .dswx-role-layout { grid-template-columns: minmax(0, 1fr); }
    .dswx-role-list { max-block-size: 220px; overflow: auto; border-inline-end: none; border-bottom: 1px solid var(--role-border); }
  }
`
