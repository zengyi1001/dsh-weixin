import { randomInt, randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { ScheduleService } from '@deepseek-ai/dsh-schedule'
import type { WeixinChannel } from 'dsh-weixin/channel'
import { executeScheduleAction, prepareScheduleAction, readScheduleDetail, readScheduleList, ScheduleActionError } from './actions.js'
import { decideSchedule } from './model.js'
import { attachScheduleNotifications } from './notifications.js'
import { ScheduleOperations } from './operations.js'

type Inbox = ReturnType<ReturnType<WeixinChannel['registerConsumer']>['registerCapability']>['inbox']
type Claim = NonNullable<Awaited<ReturnType<Inbox['claimNext']>>>
type RecentTurn = { request: string; reply: string }
type Confirmation = {
  id: string
  action: Awaited<ReturnType<typeof prepareScheduleAction>>
  conversationId: string
  code: string
  expiresAt: number
  waitId?: string
}
type Plan = { kind: 'reply'; text: string } | { kind: 'clarify'; question: string }
  | { kind: 'confirm'; confirmation: Confirmation }

const CONSUMER = {
  title: 'DSH 定时任务',
  version: '3',
  description: '在微信查询和管理 DSH 的自动化任务，并接收每轮任务的运行结果。创建、修改、暂停、恢复和删除均需本人确认。',
}

const CAPABILITY = {
  capabilityId: 'schedule-read',
  title: '管理 DSH 定时任务',
  description: '查询自动化任务、运行状态、计划时间、周期和详情，并在每轮定时任务运行结束后接收结果。可以用自然语言创建一次性或周期任务，修改标题、执行内容或时间，也可暂停、恢复和删除单个任务。每次变更需要本人确认。',
  examples: ['有哪些定时任务', '每天汇总 AI 新闻的任务下次什么时候运行', '每天上午九点提醒我查看待办',
    '把新闻汇总改到每周一上午十点', '暂停这个定时任务', '恢复新闻汇总任务', '删除刚才说的定时任务'],
  repliesWith: ['text'] as ['text'],
}

const WRITE_REF = 'schedule-write:'
const QUERY_REF = 'schedule-query:'
const WAIT_MS = 120_000
const MODEL_TIMEOUT_MS = 35_000
const WRITE_TIMEOUT_MS = 12_000
const MAX_CACHED = 100
const UNKNOWN_OUTCOME = '这次操作的结果尚未确认。请先在 DSH 的自动化任务中核对，再决定是否重新发起。'

const reply = (text: string): Extract<Plan, { kind: 'reply' }> => ({ kind: 'reply', text })

function remember<T>(cache: Map<string, T>, key: string, value: T): void {
  cache.delete(key)
  cache.set(key, value)
  if (cache.size <= MAX_CACHED) return
  const oldest = cache.keys().next().value
  if (oldest !== undefined) cache.delete(oldest)
}

function shortLine(value: string, limit: number): string {
  return value.replace(/\s+/gu, ' ').trim().slice(0, limit)
}

function clarificationContext(claim: Claim): { previousQuery?: string; previousQuestion?: string } {
  if (!claim.waitId || !claim.stateRef?.startsWith(QUERY_REF)) return {}
  const [previousQuery, previousQuestion] = claim.stateRef.slice(QUERY_REF.length).split('\n')
  return { previousQuery, previousQuestion }
}

function writeSignal(parent: AbortSignal, claim: Claim, proposal: Confirmation): AbortSignal {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(WRITE_TIMEOUT_MS)])
  const checkSignal = signal.throwIfAborted.bind(signal)
  const { operation } = proposal.action
  const timing = operation.kind === 'create' ? operation.request.timing
    : operation.request.action === 'update' ? operation.request.patch.timing : undefined
  const oneShotAt = timing?.kind === 'at' && typeof timing.at === 'string' ? Date.parse(timing.at) : undefined
  // The pinned native SDK calls this again inside its serialized write queue.
  // Recheck the channel grant and lease at that boundary as well.
  Object.defineProperty(signal, 'throwIfAborted', { value: () => {
    checkSignal()
    claim.assertCurrent()
    if (Date.now() >= proposal.expiresAt) throw new ScheduleActionError('这次定时任务确认已失效，请重新发起。')
    if (oneShotAt !== undefined && Date.now() >= oneShotAt) throw new ScheduleActionError('计划时间已经过去，请指定一个未来的时间。')
  } })
  return signal
}

export function applyScheduleWeixin(ctx: Context): void {
  const channel = ctx.get('weixinChannel') as WeixinChannel | undefined
  const schedule = ctx.get('schedule') as ScheduleService | undefined
  if (!channel || !schedule) return

  const profile = ctx.get('profileContext') as { dir?: string } | undefined
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const consumer = channel.registerConsumer(CONSUMER)
  const { targetId, inbox } = consumer.registerCapability(CAPABILITY)

  const lifetime = new AbortController()
  const pending = new Map<string, Confirmation>()
  const plans = new Map<string, Plan>()
  const history = new Map<string, RecentTurn[]>()
  let journal: ScheduleOperations | undefined
  let draining: Promise<void> | undefined
  let wakePending = false
  let accessTimer: ReturnType<typeof setTimeout> | undefined
  let accessWarned = false
  let channelRequestId: string | undefined

  function approvedGrant(): string | undefined {
    if (lifetime.signal.aborted || channelRequestId === undefined) return undefined
    return consumer.getAccess().find(request => request.id === channelRequestId && request.status === 'approved')?.id
  }

  const notifications = profile?.dir ? attachScheduleNotifications({
    ctx, schedule, profileDir: profile.dir, approvedGrant,
    send: message => consumer.sendToOwner({ ...message, targetId }),
    delivery: id => consumer.getDelivery(id),
    reportError: () => ctx.logger.warn('dsh-schedule-weixin: could not process a schedule result'),
  }) : undefined

  function requestAccess(): void {
    if (lifetime.signal.aborted) return
    let delay = 30_000
    try {
      channelRequestId = consumer.requestAccess({ targetId, permissions: ['inbound.auto', 'interaction.reply', 'send.text'] }).requestId
      notifications?.wake()
      accessWarned = false
    } catch {
      delay = 5000
      if (!accessWarned) {
        ctx.logger.warn('dsh-schedule-weixin: channel approval request unavailable; retrying')
        accessWarned = true
      }
    }
    accessTimer = setTimeout(requestAccess, delay)
    accessTimer.unref()
  }

  async function confirm(claim: Claim, service: ScheduleService): Promise<Plan> {
    if (typeof claim.assertCurrent !== 'function' || !profile?.dir) {
      return reply('当前微信通道无法提交变更，请在 DSH 的自动化任务中操作。')
    }
    claim.assertCurrent()
    const id = claim.stateRef!.slice(WRITE_REF.length)
    const proposal = pending.get(id)
    let operations: ScheduleOperations
    try {
      operations = journal ??= new ScheduleOperations(profile.dir)
      const prior = operations.read(claim.requestId)
      if (prior) return reply(prior.kind === 'completed' ? prior.text : UNKNOWN_OUTCOME)
    } catch {
      ctx.logger.warn('dsh-schedule-weixin: operation journal unavailable')
      return reply('暂时无法提交定时任务变更，请在 DSH 的自动化任务中操作。')
    }

    if (!proposal || proposal.conversationId !== claim.conversationId || proposal.waitId !== claim.waitId
      || proposal.expiresAt <= Date.now()) return reply('这次定时任务确认已失效，请重新发起。')

    const answer = claim.text.trim().toUpperCase()
    pending.delete(id)
    if (answer !== `确认 ${proposal.code}`) {
      return reply(answer === `取消 ${proposal.code}` ? '已取消这次定时任务变更。' : '这次变更未确认。如需继续，请重新发起。')
    }

    const signal = writeSignal(lifetime.signal, claim, proposal)
    try {
      if (!operations.start(claim.requestId)) {
        const prior = operations.read(claim.requestId)
        return reply(prior?.kind === 'completed' ? prior.text : UNKNOWN_OUTCOME)
      }
    } catch {
      ctx.logger.warn('dsh-schedule-weixin: operation journal reservation failed')
      return reply('暂时无法提交定时任务变更，请在 DSH 的自动化任务中操作。')
    }

    let outcome: string
    try {
      signal.throwIfAborted()
      outcome = await executeScheduleAction(service, proposal.action, signal)
    } catch (error) {
      if (error instanceof ScheduleActionError) outcome = error.message
      else {
        ctx.logger.warn('dsh-schedule-weixin: native operation outcome is unknown')
        return reply(UNKNOWN_OUTCOME)
      }
    }
    try {
      operations.complete(claim.requestId, outcome)
    } catch {
      ctx.logger.warn('dsh-schedule-weixin: could not record the native operation outcome')
    }
    return reply(outcome)
  }

  async function plan(claim: Claim, service: ScheduleService): Promise<Plan> {
    if (claim.waitId && claim.stateRef?.startsWith(WRITE_REF)) return confirm(claim, service)
    const canWrite = Boolean(profile?.dir) && typeof claim.assertCurrent === 'function'
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(MODEL_TIMEOUT_MS)])
    const context = clarificationContext(claim)
    let decision
    try {
      decision = await decideSchedule(ctx, {
        text: claim.text.slice(0, 4000),
        recent: history.get(claim.conversationId),
        ...context,
        timeZone,
        now: Date.now(),
        list: query => readScheduleList(service, timeZone, query),
        detail: id => readScheduleDetail(service, id, timeZone),
        allowWrites: canWrite,
      }, signal)
    } catch {
      lifetime.signal.throwIfAborted()
      ctx.logger.warn('dsh-schedule-weixin: could not complete a Weixin model request')
      return reply('定时任务暂时无法处理这条请求，请稍后重试。')
    }
    if (decision.kind !== 'propose') return decision
    if (!canWrite) return reply('当前微信通道无法提交变更，请在 DSH 的自动化任务中操作。')
    claim.assertCurrent()
    try {
      const action = await prepareScheduleAction(service, decision.action, timeZone, Date.now())
      return { kind: 'confirm', confirmation: {
        id: randomUUID(),
        action,
        conversationId: claim.conversationId,
        code: randomInt(1_000_000).toString().padStart(6, '0'),
        expiresAt: Date.now() + WAIT_MS,
      } }
    } catch (error) {
      if (error instanceof ScheduleActionError) return reply(error.message)
      ctx.logger.warn('dsh-schedule-weixin: could not prepare a native operation')
      return reply('暂时无法准备这次定时任务变更，请稍后重试。')
    }
  }

  async function handle(claim: Claim, service: ScheduleService): Promise<string | undefined> {
    let result = plans.get(claim.requestId)
    if (result === undefined) {
      result = await plan(claim, service)
      remember(plans, claim.requestId, result)
    }
    if (result.kind === 'confirm') {
      const proposal = result.confirmation
      for (const [id, item] of pending) if (item.expiresAt <= Date.now()) pending.delete(id)
      if (proposal.expiresAt > Date.now() && (pending.size < MAX_CACHED || pending.has(proposal.id))) {
        const accept = `确认 ${proposal.code}`
        const cancel = `取消 ${proposal.code}`
        const wait = await claim.requestReply({
          text: `${proposal.action.preview}\n\n两分钟内回复「${accept}」提交，或回复「${cancel}」取消。`,
          taskLabel: '确认定时任务变更',
          expectedAnswers: [accept, cancel],
          expiresAt: proposal.expiresAt,
          stateRef: WRITE_REF + proposal.id,
        })
        if (wait.status === 'waiting' || wait.status === 'answered') {
          proposal.waitId = wait.waitId
          pending.set(proposal.id, proposal)
          return undefined
        }
      }
      result = reply('这次变更未提交，请重新发起。')
      remember(plans, claim.requestId, result)
    }
    if (result.kind === 'clarify') {
      const { previousQuery = claim.text } = clarificationContext(claim)
      const wait = await claim.requestReply({
        text: result.question,
        taskLabel: 'DSH 定时任务',
        expiresAt: Date.now() + WAIT_MS,
        stateRef: `${QUERY_REF}${shortLine(previousQuery, 60)}\n${shortLine(result.question, 65)}`,
      })
      if (wait.status !== 'cancelled' && wait.status !== 'expired') return result.question
      result = reply('这次追问未能送达，请重新发起定时任务请求。')
      remember(plans, claim.requestId, result)
    }
    const receipt = await claim.reply({ text: result.text, idempotencyKey: `${claim.requestId}:schedule` })
    if (receipt.status !== 'accepted' && receipt.status !== 'partial') throw new Error('Weixin reply not accepted')
    return receipt.status === 'accepted' ? result.text : undefined
  }

  async function drain(service: ScheduleService): Promise<void> {
    while (!lifetime.signal.aborted) {
      const claim = await inbox.claimNext()
      if (!claim) return
      try {
        const text = await handle(claim, service)
        await inbox.ack(claim.claimToken)
        plans.delete(claim.requestId)
        if (text !== undefined) {
          const request = claim.waitId && claim.stateRef?.startsWith(WRITE_REF)
            ? '回应定时任务变更确认' : claim.text.slice(0, 480)
          const recent = (history.get(claim.conversationId) ?? []).slice(-3)
          remember(history, claim.conversationId, [...recent, { request, reply: text.slice(0, 900) }])
        }
      } catch {
        await inbox.release(claim.claimToken).catch(() => {})
        throw new Error('Schedule inbox processing incomplete')
      }
    }
  }

  function wake(): void {
    if (lifetime.signal.aborted) return
    if (draining) {
      wakePending = true
      return
    }
    if (!schedule) return
    draining = drain(schedule).catch(() => {
      if (!lifetime.signal.aborted) ctx.logger.warn('dsh-schedule-weixin: could not process a Weixin inbox item')
    }).finally(() => {
      draining = undefined
      if (!wakePending) return
      wakePending = false
      wake()
    })
  }

  const unsubscribe = inbox.onAvailable(wake)
  const unsubscribeSchedule = ctx.on('schedule/changed', () => notifications?.wake())
  const unsubscribeForwarding = ctx.on('weixin/schedule-result-forwarding', () => {
    try { return notifications && approvedGrant() ? true : undefined }
    catch { return undefined }
  })
  ctx.effect(() => async () => {
    lifetime.abort()
    unsubscribe()
    unsubscribeSchedule()
    unsubscribeForwarding()
    clearTimeout(accessTimer)
    await notifications?.close()
    await draining
    journal?.close()
    plans.clear()
    pending.clear()
    history.clear()
  }, 'dsh-schedule-weixin: stop schedule inbox')
  requestAccess()
  wake()
}
