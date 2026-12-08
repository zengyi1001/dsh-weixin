import {
  createAfterScheduleRecord, createAtScheduleRecord, createDailyScheduleRecord,
  createEveryScheduleRecord, createWeeklyScheduleRecord, ScheduleId, ScheduleInputError,
  type ScheduleCatalogEntry, type ScheduleCreateRequest, type ScheduleEditRequest, type ScheduleEditResult,
  type ScheduleService, type ScheduleTiming,
} from '@deepseek-ai/dsh-schedule'

type Timing = Exclude<ScheduleTiming, { kind: 'cron' | 'rrule' }>
type Patch = { title?: string; prompt?: string; timing?: Timing }
export type ScheduleAction = { kind: 'create'; title: string; prompt: string; timing: Timing }
  | { kind: 'edit'; id: string; patch: Patch }
  | { kind: 'pause' | 'resume' | 'delete'; id: string }
export type PreparedScheduleAction = {
  preview: string
  operation: { kind: 'create'; request: ScheduleCreateRequest }
    | { kind: 'edit'; label: string; request: ScheduleEditRequest }
}

export class ScheduleActionError extends Error {}

type ScheduleQuery = { title?: string; status?: ScheduleCatalogEntry['status']; offset?: number }
type ScheduleReadService = Pick<ScheduleService, 'catalog' | 'view'>

const MAX_TITLE = 120
const MAX_PROMPT = 800
const PAGE_SIZE = 25
const WEEKDAYS = '一二三四五六日'
const LABELS = { edit: '修改', pause: '暂停', resume: '恢复', delete: '删除' } as const
const STATUSES = { active: '启用', paused: '已暂停', ended: '已结束' } as const

function hasFields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.keys(value).every(key => keys.includes(key))
}

function validText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && value.trim().length > 0
}

function validId(value: unknown): value is string {
  return validText(value, 160) && value === value.trim()
}

function normalizeClock(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?$/u.test(value)) return undefined
  return value.length === 5 ? value + ':00' : value
}

function parseTiming(value: unknown): Timing | undefined {
  if (!hasFields(value, ['kind', 'after_seconds', 'every_seconds', 'at', 'daily', 'weekly'])) return undefined
  switch (value.kind) {
    case 'after':
      if (hasFields(value, ['kind', 'after_seconds']) && typeof value.after_seconds === 'number'
        && Number.isSafeInteger(value.after_seconds) && value.after_seconds > 0) return { kind: 'after', after_seconds: value.after_seconds }
      break
    case 'every':
      if (hasFields(value, ['kind', 'every_seconds']) && typeof value.every_seconds === 'number'
        && Number.isSafeInteger(value.every_seconds) && value.every_seconds >= 60) return { kind: 'every', every_seconds: value.every_seconds }
      break
    case 'at': {
      if (!hasFields(value, ['kind', 'at'])) break
      const at = value.at
      if (typeof at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/u.test(at)) return { kind: 'at', at }
      if (!hasFields(at, ['date', 'time', 'time_zone']) || typeof at.date !== 'string' || !/^\d{4}-\d\d-\d\d$/u.test(at.date)
        || !validText(at.time_zone, 100)) break
      const time = normalizeClock(at.time)
      if (time) return { kind: 'at', at: { date: at.date, time, time_zone: at.time_zone } }
      break
    }
    case 'daily':
    case 'weekly': {
      const kind = value.kind
      if (!hasFields(value, ['kind', kind])) break
      const data = value[kind]
      if (!hasFields(data, kind === 'daily' ? ['time', 'time_zone'] : ['time', 'time_zone', 'weekdays'])
        || !validText(data.time_zone, 100)) break
      const time = normalizeClock(data.time)
      if (!time) break
      if (kind === 'daily') return { kind, daily: { time, time_zone: data.time_zone } }
      const weekdays = data.weekdays
      if (Array.isArray(weekdays) && weekdays.length && weekdays.every(day => Number.isInteger(day) && day >= 1 && day <= 7)
        && new Set(weekdays).size === weekdays.length) return { kind, weekly: { time, time_zone: data.time_zone, weekdays: [...weekdays] } }
      break
    }
  }
  return undefined
}

export function parseScheduleAction(kind: string, args: unknown): ScheduleAction | undefined {
  if (kind === 'create') {
    if (!hasFields(args, ['title', 'prompt', 'timing']) || !validText(args.title, MAX_TITLE) || !validText(args.prompt, MAX_PROMPT)) return
    const timing = parseTiming(args.timing)
    if (timing) return { kind, title: args.title.trim(), prompt: args.prompt.trim(), timing }
  } else if (kind === 'edit') {
    if (!hasFields(args, ['id', 'patch']) || !validId(args.id) || !hasFields(args.patch, ['title', 'prompt', 'timing'])) return
    const patch: Patch = {}
    if ('title' in args.patch) {
      if (!validText(args.patch.title, MAX_TITLE)) return
      patch.title = args.patch.title.trim()
    }
    if ('prompt' in args.patch) {
      if (!validText(args.patch.prompt, MAX_PROMPT)) return
      patch.prompt = args.patch.prompt.trim()
    }
    if ('timing' in args.patch) {
      const timing = parseTiming(args.patch.timing)
      if (!timing) return
      patch.timing = timing
    }
    if (Object.keys(patch).length) return { kind, id: args.id, patch }
  } else if ((kind === 'pause' || kind === 'resume' || kind === 'delete') && hasFields(args, ['id']) && validId(args.id)) {
    return { kind, id: args.id }
  }
}

function formatTime(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('zh-CN', { timeZone, dateStyle: 'medium', timeStyle: 'medium', hour12: false }).format(new Date(iso))
}

function displayClock(value: string): string {
  return value.replace(/:00\.000$/u, '').replace(/\.000$/u, '')
}

function describeTiming(task: ScheduleCatalogEntry | ReturnType<typeof previewRecord>, timeZone: string): string {
  switch (task.kind) {
    case 'every': return `每 ${task.everySeconds} 秒`
    case 'daily': return `每天 ${displayClock(task.time)}（${task.timeZone}）`
    case 'weekly': return `每周${task.weekdays.map(day => WEEKDAYS[day - 1]).join('、')} ${displayClock(task.time)}（${task.timeZone}）`
    case 'cron': return `Cron ${task.expression}（${task.timeZone}）`
    case 'rrule': return task.rrule
    default: return `${formatTime(task.scheduledAt, timeZone)}（${timeZone}）`
  }
}

function nativeError(error: unknown): never {
  if (!(error instanceof ScheduleInputError)) throw error
  if (error.code === 'not_future') throw new ScheduleActionError('计划时间已经过去，请指定一个未来的时间。')
  if (error.code === 'frequency_too_high') throw new ScheduleActionError('任务运行得太频繁，请延长运行间隔。')
  if (error.code === 'invalid_time_zone') throw new ScheduleActionError('所选时区无效，请指定有效的时区。')
  if (error.code === 'subagent_session') throw new ScheduleActionError('这项任务的目标会话不支持定时投递。')
  throw new ScheduleActionError('这次变更的任务内容或计划时间无效，请核对后重新发起。')
}

function previewRecord(timing: Timing, now: number) {
  const id = ScheduleId('weixin-schedule-preview')
  const title = '预览'
  const prompt = '预览'
  try {
    switch (timing.kind) {
      case 'after': return createAfterScheduleRecord(id, prompt, timing.after_seconds, now, title)
      case 'at': return createAtScheduleRecord(id, prompt, timing.at, now, title)
      case 'every': return createEveryScheduleRecord(id, prompt, timing.every_seconds, now, title)
      case 'daily': return createDailyScheduleRecord(id, prompt, timing.daily, now, title)
      case 'weekly': return createWeeklyScheduleRecord(id, prompt, timing.weekly, now, title)
    }
  } catch (error) {
    return nativeError(error)
  }
}

function prepareTiming(timing: Timing, timeZone: string, now: number): { timing: Timing; label: string } {
  const record = previewRecord(timing, now)
  const label = timing.kind === 'at' && typeof timing.at === 'object'
    ? `${formatTime(record.scheduledAt, timing.at.time_zone)}（${timing.at.time_zone}）`
    : describeTiming(record, timeZone)
  // Keep the one-shot instant shown in the preview fixed while waiting for approval.
  return { timing: timing.kind === 'after' || timing.kind === 'at' ? { kind: 'at', at: record.scheduledAt } : timing, label }
}

export async function prepareScheduleAction(schedule: Pick<ScheduleService, 'view'>, action: ScheduleAction,
  timeZone: string, now: number): Promise<PreparedScheduleAction> {
  if (action.kind === 'create') {
    const timing = prepareTiming(action.timing, timeZone, now)
    return {
      preview: `将创建并启用「${action.title}」\n运行规则：${timing.label}\n任务内容：\n${action.prompt}\n首次到期时会创建一个 DSH 会话，运行结束后可在微信收到结果。`,
      operation: { kind: 'create', request: { title: action.title, prompt: action.prompt, timing: timing.timing } },
    }
  }

  const current = await schedule.view({ id: ScheduleId(action.id) })
  if ('code' in current) throw new ScheduleActionError('找不到这项定时任务，可能已被删除。')
  if (action.kind === 'pause' && current.status !== 'active') throw new ScheduleActionError(`这项任务${STATUSES[current.status]}。`)
  if (action.kind === 'resume' && current.status !== 'paused') {
    throw new ScheduleActionError(current.status === 'ended' ? '这项任务已结束，可以另设新的运行时间。' : '这项任务已启用。')
  }
  const expectedUpdatedAt = current.updatedAt ?? null
  const label = LABELS[action.kind]
  const lines = [`将${label}定时任务「${current.title}」`]
  if (action.kind === 'delete') {
    lines.push('删除后将停止后续运行。')
    return { preview: lines.join('\n'), operation: { kind: 'edit', label,
      request: { id: current.id, action: 'delete', expectedUpdatedAt } } }
  }
  const patch = action.kind === 'edit' ? { ...action.patch } : { active: action.kind === 'resume' }
  if (action.kind === 'edit') {
    if (action.patch.title !== undefined) lines.push(`新标题：${action.patch.title}`)
    if (action.patch.timing !== undefined) {
      const timing = prepareTiming(action.patch.timing, timeZone, now)
      Object.assign(patch, { timing: timing.timing })
      lines.push(`新运行规则：${timing.label}`)
    }
    if (action.patch.prompt !== undefined) lines.push(`新任务内容：\n${action.patch.prompt}`)
  } else {
    lines.push(`运行规则：${describeTiming(current, timeZone).slice(0, 160)}`)
  }
  return { preview: lines.join('\n'), operation: { kind: 'edit', label,
    request: { id: current.id, action: 'update', patch, expectedUpdatedAt } } }
}

export async function executeScheduleAction(schedule: Pick<ScheduleService, 'create' | 'edit'>,
  prepared: PreparedScheduleAction, signal: AbortSignal): Promise<string> {
  const { operation } = prepared
  let result: ScheduleEditResult
  try {
    result = operation.kind === 'create'
      ? await schedule.create(operation.request, undefined, signal)
      : await schedule.edit(operation.request, undefined, signal)
  } catch (error) {
    return nativeError(error)
  }
  if ('code' in result) throw new ScheduleActionError(result.code === 'schedule_conflict'
    ? '这项任务在确认期间发生了变化，请查看最新状态并重新发起。' : '找不到这项定时任务，可能已被删除。')
  if ('deleted' in result) return '已删除定时任务。'
  const label = operation.kind === 'create' ? '创建' : operation.label
  return `已${label}定时任务「${result.title}」，当前状态为${STATUSES[result.status]}。`
}

function scheduleSummary(task: ScheduleCatalogEntry, timeZone: string) {
  return { id: task.id, title: task.title, status: STATUSES[task.status],
    timing: describeTiming(task, timeZone).slice(0, 500),
    ...(task.status === 'active' ? { nextRun: formatTime(task.scheduledAt, timeZone), timeZone } : {}) }
}

export async function readScheduleList(schedule: Pick<ScheduleService, 'catalog'>, timeZone: string, query: ScheduleQuery = {}) {
  const title = query.title?.toLowerCase()
  const items = (await schedule.catalog()).filter(task =>
    (!title || task.title.toLowerCase().includes(title)) && (!query.status || task.status === query.status))
  const offset = query.offset ?? 0
  const page = items.slice(offset, offset + PAGE_SIZE).map(task => scheduleSummary(task, timeZone))
  return { items: page, total: items.length, nextOffset: offset + page.length < items.length ? offset + page.length : null }
}

export async function readScheduleDetail(schedule: ScheduleReadService, id: string, timeZone: string) {
  const task = await schedule.view({ id: ScheduleId(id) })
  if ('code' in task) return { found: false }
  return { found: true, ...scheduleSummary(task, timeZone), prompt: task.prompt.slice(0, 1200),
    promptTruncated: task.prompt.length > 1200, ...(task.executionActive ? { running: true } : {}),
    ...(task.lastDelivery ? { lastDelivery: formatTime(task.lastDelivery.deliveredAt, timeZone) } : {}) }
}
