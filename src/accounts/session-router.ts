import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { ContentBlock, UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { createHash, randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { SqliteChannelStore } from '../channel/store.js'
import { channelWorkspace, restrictWeixinAgent } from '../chat.js'
import type { AccountConfigStore } from './store.js'
import type { DshSessionOption, SessionTargetMode } from './types.js'

const MAX_PENDING_PER_SESSION = 20
const MAX_SEEN_IDS = 4000
const FAILURE_NOTICE_DEDUPE_MS = 15_000
const RESUME_OWNERSHIP_RETRY_MS = [100, 250, 500] as const
const TURN_FAILED = '这条消息未能处理，请检查 DSH 的模型设置后重试。'
const PINNED_SESSION_MISSING = '指定的 DSH 会话已不存在，这条消息未能投递。请在 DSH Web 的「微信 ClawBot → 会话设置」中重新选择目标会话，然后重发。'
const PINNED_SESSION_ARCHIVED = '指定的 DSH 会话已归档。请在「微信 ClawBot → 会话设置」中重新选择目标会话，或在 DSH 中取消归档，然后重发。'
const AUTO_SESSION_ARCHIVED = '当前 DSH 会话已归档。请重发消息，微信会开启新的独立会话。'
const WEIXIN_RESTRICTED_PRESET = 'dsh-weixin-restricted'
const CLAWBOT_PROMPT_SECTION = 'dsh-weixin:instructions'
const CLAWBOT_SYSTEM_PROMPT = [
  '你是通过微信与用户对话的 DeepSeek Harness ClawBot。',
  '用用户使用的语言回答。自我介绍时说明你的身份和当前会话能够完成的事。',
  '只使用这次请求实际提供的工具。需要业务数据或执行操作时，根据用户意图选择可用工具。',
  '以用户当前请求为主。实时信息以工具取得的来源与时间为准。',
].join('\n')

export interface InboundRouteInput {
  accountId: string
  bindingEpoch: string
  peerId: string
  messageId: string
  contextToken: string
  text: string
  content: ContentBlock[]
  attachments?: string[]
}

export interface InboundRouteOutcome {
  outcome: 'queued' | 'ignored' | 'rejected'
  reason?: string
  sessionId?: string
  mode?: SessionTargetMode
  fallback?: boolean
}

export interface DeliverReplyInput {
  accountId: string
  peerId: string
  contextToken: string
  text: string
  requestId?: string
  sessionId?: string
}

export interface SessionRouterDeps {
  ctx: Context
  store?: SqliteChannelStore
  accounts: AccountConfigStore
  signal: AbortSignal
  deliverReply(input: DeliverReplyInput): Promise<void>
  showTyping?(accountId: string, peerId: string, contextToken: string, turnSignal: AbortSignal): Promise<void>
  installAgentTools?(
    accountId: string,
    agentCtx: Context,
    isWeixinTurn: () => boolean,
  ): { has(name: string): boolean; dispose(): void } | undefined
  workspaceDir?: () => Promise<string>
  autoSessionIdStore?: {
    get(key: string): string | undefined
    set(key: string, sessionId: string): void | Promise<void>
  }
}

interface PendingTurn {
  targetMode: SessionTargetMode
  accountId: string
  bindingEpoch: string
  peerId: string
  contextToken: string
  requestId: string
}

interface ActiveTurn extends PendingTurn {
  turn: number
  messageId: string
  text?: string
  typing?: AbortController
}

interface ManagedSession {
  sessionId: string
  handle: AgentHandle
  kind: 'auto' | 'pinned'
  detach?: () => Promise<void>
}

interface PersistenceSnapshotLike {
  header?: {
    id?: string
    title?: string
    name?: string
    cwd?: string
    archived?: boolean
    createdAt?: number | string
    updatedAt?: number | string
  }
}

function isSessionArchived(ctx: Context, sessionId: string, header?: unknown): boolean {
  if ((header as { archived?: boolean } | undefined)?.archived === true) return true
  const registry = ctx.get('workspaceRegistry') as { archivedSessionIds?: readonly string[] } | undefined
  return registry?.archivedSessionIds?.includes(sessionId) === true
}

function toTimestamp(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

function workspaceLabel(cwd?: string): string {
  if (!cwd || !cwd.trim()) return '默认工作区'
  const cleaned = cwd.trim().replace(/[\\/]+$/u, '')
  return basename(cleaned) || cleaned
}

function extractTitleFromEvents(events: readonly SessionEvent[] | undefined): string | undefined {
  if (!events?.length) return undefined
  let explicitTitle: string | undefined
  let firstUserText: string | undefined
  for (const event of events) {
    const raw = event as { type?: string; data?: Record<string, unknown> }
    if (raw.type === 'session/title') {
      const candidate = typeof raw.data?.title === 'string'
        ? raw.data.title
        : typeof raw.data?.text === 'string'
          ? raw.data.text
          : undefined
      if (candidate?.trim()) explicitTitle = candidate.trim()
    } else if (!firstUserText && raw.type === 'user/message') {
      const content = (raw.data?.content ?? (raw.data?.message as { content?: unknown } | undefined)?.content) as Array<{ type?: string; text?: string }> | undefined
      if (Array.isArray(content)) {
        const text = content
          .filter(block => block?.type === 'text' && typeof block.text === 'string')
          .map(block => block.text!.trim())
          .join(' ')
          .replace(/\s+/gu, ' ')
          .trim()
        if (text) firstUserText = Array.from(text).slice(0, 36).join('') + (Array.from(text).length > 36 ? '…' : '')
      }
    }
  }
  return explicitTitle ?? firstUserText
}

function readProjectedTitle(ctx: Context, header: NonNullable<PersistenceSnapshotLike['header']>, liveSession?: unknown): string | undefined {
  try {
    if (liveSession) {
      const projections = ctx.get('sessionProjections') as {
        snapshot?: (session: unknown, keys: readonly string[]) => { values?: Record<string, unknown> }
      } | undefined
      const projected = projections?.snapshot?.(liveSession, ['title'])?.values?.title
      if (typeof projected === 'string' && projected.trim()) return projected.trim()
    }
    const cache = ctx.get('sessionProjectionCache') as {
      cachedSnapshot?: (header: unknown, keys: readonly string[]) => { values?: Record<string, unknown> } | undefined
      cachedPredecessorTitle?: (header: unknown) => { values?: Record<string, unknown> } | undefined
    } | undefined
    const cached = cache?.cachedSnapshot?.(header, ['title'])?.values?.title
      ?? cache?.cachedPredecessorTitle?.(header)?.values?.title
    if (typeof cached === 'string' && cached.trim()) return cached.trim()
  } catch {
    // Fall back to reading events directly.
  }
  return undefined
}

export async function listSelectableSessions(ctx: Context, query = ''): Promise<DshSessionOption[]> {
  const persistence = ctx.get('sessionPersistence') as {
    list?: () => Promise<readonly PersistenceSnapshotLike[]> | readonly PersistenceSnapshotLike[]
    open?: (id: SessionId, access: 'read') => Promise<{
      read: (offset?: number, length?: number) => Promise<{ events: readonly SessionEvent[] }>
      close: () => Promise<void>
    }>
  } | undefined
  const items: DshSessionOption[] = []
  const seen = new Set<string>()

  if (typeof persistence?.list === 'function') {
    try {
      const snapshots = await persistence.list()
      const candidates: Array<{ sessionId: string; header: NonNullable<PersistenceSnapshotLike['header']>; updatedAt: number; active: boolean }> = []
      for (const snap of snapshots ?? []) {
        const header = snap?.header
        if (!header) continue
        const sessionId = typeof header.id === 'string' ? header.id : ''
        if (!sessionId || seen.has(sessionId) || isSessionArchived(ctx, sessionId, header)) continue
        if ((header as { origin?: string }).origin === 'subagent') continue
        seen.add(sessionId)
        const updatedAt = toTimestamp(header.updatedAt) || toTimestamp(header.createdAt)
        const active = Boolean(ctx.agents?.get?.(sessionId as SessionId))
        candidates.push({ sessionId, header, updatedAt, active })
      }
      candidates.sort((a, b) => Number(b.active) - Number(a.active) || b.updatedAt - a.updatedAt)

      for (const entry of candidates.slice(0, 80)) {
        const { sessionId, header, updatedAt, active } = entry
        const cwd = typeof header.cwd === 'string' && header.cwd.trim() ? header.cwd.trim() : undefined
        const workspace = workspaceLabel(cwd)
        const live = ctx.agents?.get?.(sessionId as SessionId)
        let title = (typeof header.title === 'string' && header.title.trim())
          || (typeof header.name === 'string' && header.name.trim())
          || readProjectedTitle(ctx, header, live?.session)
          || undefined
        if (!title) {
          if (live) {
            title = extractTitleFromEvents(live.session.snapshotEvents())
          } else if (typeof persistence.open === 'function') {
            try {
              const reader = await persistence.open(sessionId as SessionId, 'read')
              try {
                const { events } = await reader.read(0, 128)
                title = extractTitleFromEvents(events)
              } finally {
                await reader.close()
              }
            } catch {
              // Ignore unreadable cold session title.
            }
          }
        }
        items.push({
          sessionId,
          workspace,
          title: title || '未命名会话',
          ...(cwd ? { cwd } : {}),
          updatedAt,
          active,
        })
      }
    } catch {
      // Fall through with whatever sessions are discoverable.
    }
  }

  const normalized = query.trim().toLowerCase()
  const filtered = normalized
    ? items.filter(item =>
      item.title.toLowerCase().includes(normalized)
      || item.workspace.toLowerCase().includes(normalized)
      || (item.cwd?.toLowerCase().includes(normalized) ?? false))
    : items

  return filtered.slice(0, 80)
}

function isOwnedWriteHandleError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes('already owned by an active write handle') || message.includes('SessionAlreadyOwnedError')
}

function isMissingSessionError(error: unknown, sessionId: string): boolean {
  if (typeof error !== 'object' || error === null) return false
  const failure = error as { code?: unknown; name?: unknown; message?: unknown; sessionId?: unknown }
  if (typeof failure.sessionId === 'string' && failure.sessionId !== sessionId) return false
  return failure.name === 'SessionPersistenceNotFoundError' || failure.code === 'session/not-found'
    || (typeof failure.message === 'string' && failure.message.includes(`session "${sessionId}" not found`))
}

function isArchivedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  const name = error instanceof Error ? error.name : ''
  return /archived/iu.test(message) || /archived/iu.test(name)
}

function prefixContentWithSender(content: ContentBlock[], label: string): ContentBlock[] {
  const prefix = `[微信 · ${label}] `
  const copy = content.map(block => ({ ...block }))
  const firstText = copy.find(block => block.type === 'text' && typeof (block as { text?: unknown }).text === 'string') as { type: 'text'; text: string } | undefined
  if (firstText) {
    firstText.text = `${prefix}${firstText.text}`
    return copy
  }
  return [{ type: 'text', text: prefix.trimEnd() }, ...copy]
}

export class WeixinSessionRouter {
  private readonly seen = new Set<string>()
  private readonly seenOrder: string[] = []
  private readonly autoSessions = new Map<string, string>()
  private readonly managed = new Map<string, ManagedSession>()
  private readonly opening = new Map<string, Promise<ManagedSession>>()
  private readonly pendingBySession = new Map<string, Map<string, PendingTurn>>()
  private readonly activeBySession = new Map<string, ActiveTurn>()
  private readonly sessionQueues = new Map<string, Promise<void>>()
  private readonly failureNoticeAt = new Map<string, number>()
  private readonly accountActiveTurns = new Map<string, number>()
  private readonly accountIdleWaiters = new Map<string, Set<() => void>>()
  private readonly consumerTools = new WeakMap<Agent, (name: string) => boolean>()
  private readonly detachers: Array<() => void> = []

  constructor(private readonly deps: SessionRouterDeps) {
    this.attachHostListeners()
  }

  private attachHostListeners(): void {
    const { ctx } = this.deps
    this.detachers.push(ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
      const pending = this.pendingBySession.get(agent.id)?.get(message.id)
      if (!pending) return
      this.pendingBySession.get(agent.id)?.delete(message.id)
      const active: ActiveTurn = {
        ...pending,
        turn,
        messageId: message.id,
      }
      this.activeBySession.set(agent.id, active)
      this.incrementActiveTurn(pending.accountId)
      if (this.deps.showTyping) {
        active.typing = new AbortController()
        void this.deps.showTyping(pending.accountId, pending.peerId, pending.contextToken, active.typing.signal).catch(() => {})
      }
    }))

    this.detachers.push(ctx.on('agent/inbox/discarded', ({ agent, message }) => {
      const pending = this.pendingBySession.get(agent.id)
      const turn = pending?.get(message.id)
      pending?.delete(message.id)
      if (turn && !this.deps.signal.aborted && isSessionArchived(ctx, agent.id, agent.session.header)) {
        void this.notifyFailureOnce(turn.accountId, turn.peerId, turn.contextToken, 'archive_discarded',
          turn.targetMode === 'pinned' ? PINNED_SESSION_ARCHIVED : AUTO_SESSION_ARCHIVED)
      }
    }))

    this.detachers.push(ctx.on('session/event', (session, event: SessionEvent) => {
      if (this.deps.signal.aborted) return
      const active = this.activeBySession.get(session.id)
      if (!active) return
      switch (event.type) {
        case 'assistant/message': {
          if (event.data.turn !== active.turn || event.data.interrupted) break
          active.text = event.data.message.content
            .flatMap(block => block.type === 'text' ? [block.text] : [])
            .join('')
          break
        }
        case 'turn/end': {
          if (event.data.turn !== active.turn) break
          active.typing?.abort()
          this.activeBySession.delete(session.id)
          const reason = event.data.reason
          const success = reason.kind === 'completed' || reason.kind === 'max-tokens'
          const missingPinnedSession = active.targetMode === 'pinned' && reason.kind === 'error'
            && isMissingSessionError(reason.error, session.id)
          const archived = !success && (isSessionArchived(ctx, session.id, session.header)
            || (reason.kind === 'error' && isArchivedError(reason.error)))
          let replyText = success ? active.text?.trim() : TURN_FAILED
          if (archived) replyText = active.targetMode === 'pinned' ? PINNED_SESSION_ARCHIVED : AUTO_SESSION_ARCHIVED
          else if (missingPinnedSession) replyText = PINNED_SESSION_MISSING
          const finish = () => this.decrementActiveTurn(active.accountId)
          if (replyText) {
            void this.deps.deliverReply({
              accountId: active.accountId,
              peerId: active.peerId,
              contextToken: active.contextToken,
              text: replyText,
              requestId: active.requestId,
              sessionId: session.id,
            }).catch(() => {}).finally(finish)
          } else {
            finish()
          }
          break
        }
      }
    }))
  }

  isAccountTurnActive(accountId: string): boolean {
    return (this.accountActiveTurns.get(accountId) ?? 0) > 0
  }

  currentWeixinSource(agent: Agent): { weixinUserId: string; bindingEpoch: string; messageId: string } | undefined {
    const turn = this.activeBySession.get(agent.id)
    if (turn && this.deps.ctx.agents.get(agent.id) === agent) {
      return { weixinUserId: turn.peerId, bindingEpoch: turn.bindingEpoch, messageId: turn.messageId }
    }
  }

  isBoundPushSession(accountId: string, weixinUserId: string, sessionId: string): boolean {
    const config = this.deps.accounts.get(accountId)
    if (!config?.enabled) return false
    const { ctx } = this.deps
    const agent = ctx.agents.get(sessionId as SessionId)
    if (!agent || isSessionArchived(ctx, sessionId, agent.session.header)) return false
    const routing = config.routing
    if (routing.mode === 'pinned') return routing.allowPinnedSession && routing.pinnedSessionId === sessionId
    if (routing.mode !== 'auto') return false
    const key = this.autoSessionKey(accountId, weixinUserId)
    return (this.deps.autoSessionIdStore?.get(key) ?? this.autoSessions.get(key)) === sessionId
  }

  waitForAccountTurnIdle(accountId: string, signal?: AbortSignal): Promise<void> {
    if (!this.isAccountTurnActive(accountId)) return Promise.resolve()
    return new Promise<void>((resolve, reject) => {
      let waiters = this.accountIdleWaiters.get(accountId)
      if (!waiters) {
        waiters = new Set()
        this.accountIdleWaiters.set(accountId, waiters)
      }
      const onIdle = () => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }
      const onAbort = () => {
        waiters?.delete(onIdle)
        reject(signal?.reason)
      }
      waiters.add(onIdle)
      if (signal) {
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
      }
    })
  }

  private incrementActiveTurn(accountId: string): void {
    this.accountActiveTurns.set(accountId, (this.accountActiveTurns.get(accountId) ?? 0) + 1)
  }

  private decrementActiveTurn(accountId: string): void {
    const next = Math.max(0, (this.accountActiveTurns.get(accountId) ?? 1) - 1)
    if (next === 0) {
      this.accountActiveTurns.delete(accountId)
      const waiters = this.accountIdleWaiters.get(accountId)
      if (waiters) {
        this.accountIdleWaiters.delete(accountId)
        for (const resolve of waiters) resolve()
      }
    } else {
      this.accountActiveTurns.set(accountId, next)
    }
  }

  private rememberSeen(key: string): boolean {
    if (this.seen.has(key)) return false
    this.seen.add(key)
    this.seenOrder.push(key)
    while (this.seenOrder.length > MAX_SEEN_IDS) {
      const oldest = this.seenOrder.shift()
      if (oldest) this.seen.delete(oldest)
    }
    return true
  }

  private async notifyFailureOnce(
    accountId: string,
    peerId: string,
    contextToken: string,
    reason: string,
    text: string,
  ): Promise<void> {
    const key = JSON.stringify([accountId, peerId, reason])
    const now = Date.now()
    const previous = this.failureNoticeAt.get(key) ?? 0
    if (now - previous < FAILURE_NOTICE_DEDUPE_MS) return
    this.failureNoticeAt.set(key, now)
    await this.deps.deliverReply({ accountId, peerId, contextToken, text }).catch(() => {})
  }

  async routeInbound(input: InboundRouteInput): Promise<InboundRouteOutcome> {
    // L1: 账号门控与幂等去重
    const config = this.deps.accounts.get(input.accountId)
    if (!config || !config.enabled) {
      return { outcome: 'ignored', reason: 'account_disabled' }
    }
    const dedupeKey = `${input.accountId}:${input.peerId}:${input.messageId}`
    if (!this.rememberSeen(dedupeKey)) {
      return { outcome: 'ignored', reason: 'duplicate' }
    }

    // L2: 目标会话解析与显式准入校验
    let targetMode: SessionTargetMode = config.routing.mode
    let fallback = false
    let session: ManagedSession | undefined

    if (targetMode === 'pinned') {
      if (!config.routing.allowPinnedSession || !config.routing.pinnedSessionId) {
        await this.notifyFailureOnce(
          input.accountId,
          input.peerId,
          input.contextToken,
          'pinned_not_allowed',
          '当前未开启指定会话投递。请在 DSH Web 的「微信 ClawBot → 会话设置」中选择目标会话并保存，然后重发。',
        )
        return { outcome: 'rejected', reason: 'pinned_not_allowed' }
      }
      try {
        session = await this.openPinnedSession(config.routing.pinnedSessionId)
      } catch (error) {
        if (this.deps.signal.aborted) return { outcome: 'ignored', reason: 'router_stopped' }
        const missing = isMissingSessionError(error, config.routing.pinnedSessionId)
        const reason = missing ? 'pinned_missing' : isArchivedError(error) ? 'pinned_archived' : 'pinned_unavailable'
        if (config.routing.onPinnedUnavailable === 'fallback_auto') {
          fallback = true
          targetMode = 'auto'
          await this.notifyFailureOnce(
            input.accountId,
            input.peerId,
            input.contextToken,
            `${reason}:fallback`,
            '指定的目标会话当前不可用，已自动切换到独立微信会话继续处理。',
          )
        } else {
          await this.notifyFailureOnce(
            input.accountId,
            input.peerId,
            input.contextToken,
            reason,
            reason === 'pinned_archived' ? PINNED_SESSION_ARCHIVED : missing ? PINNED_SESSION_MISSING
              : '指定的 DSH 会话当前不可用。请在「微信 ClawBot → 会话设置」中检查或重新选择目标会话。',
          )
          return { outcome: 'rejected', reason }
        }
      }
    }

    if (!session) {
      session = await this.openAutoSession(input.accountId, input.peerId)
    }

    const sessionId = session.sessionId
    const pendingMap = this.ensurePendingMap(sessionId)
    if (pendingMap.size >= MAX_PENDING_PER_SESSION) {
      await this.notifyFailureOnce(
        input.accountId,
        input.peerId,
        input.contextToken,
        `queue_full:${sessionId}`,
        '当前会话待处理消息较多，请稍后再试。',
      )
      return { outcome: 'rejected', reason: 'queue_full', sessionId }
    }

    // L3 & L4: 目标会话严格 FIFO 排队（不支持插队）+ 回合归属登记
    const shouldAttribute = targetMode === 'pinned' && this.deps.accounts.countAccountsPinnedTo(sessionId) > 1
    const content: ContentBlock[] = [
      ...(shouldAttribute ? prefixContentWithSender(input.content, config.label) : input.content),
      { type: 'text', text: `[微信消息来源] weixinUserId=${JSON.stringify(input.peerId)}` },
    ]
    const requestId = randomUUID()
    const userMessageId = requestId as UserMessage['id']

    this.deps.store?.putRoute({
      bindingEpoch: input.bindingEpoch,
      peerId: input.peerId,
      messageId: input.messageId,
      requestId,
      interactionId: sessionId,
      userText: '',
      decision: targetMode === 'pinned' ? 'pinned-session' : 'auto-session',
      strategy: fallback ? 'pinned-fallback' : targetMode,
      outcome: 'queued',
    })

    const previous = this.sessionQueues.get(sessionId) ?? Promise.resolve()
    const enqueued = previous.catch(() => {}).then(async () => {
      if (this.deps.signal.aborted) return
      pendingMap.set(userMessageId, {
        targetMode,
        accountId: input.accountId,
        bindingEpoch: input.bindingEpoch,
        peerId: input.peerId,
        contextToken: input.contextToken,
        requestId,
      })
      try {
        session!.handle.agent.followup({
          id: userMessageId,
          role: 'user',
          content,
          source: { kind: 'user' },
        })
      } catch (error) {
        pendingMap.delete(userMessageId)
        throw error
      }
    }).finally(() => {
      if (this.sessionQueues.get(sessionId) === enqueued) this.sessionQueues.delete(sessionId)
    })
    this.sessionQueues.set(sessionId, enqueued)
    await enqueued

    return { outcome: 'queued', sessionId, mode: targetMode, ...(fallback ? { fallback: true } : {}) }
  }

  private ensurePendingMap(sessionId: string): Map<string, PendingTurn> {
    let map = this.pendingBySession.get(sessionId)
    if (!map) {
      map = new Map()
      this.pendingBySession.set(sessionId, map)
    }
    return map
  }

  private openPinnedSession(sessionId: string): Promise<ManagedSession> {
    const { ctx } = this.deps
    if (isSessionArchived(ctx, sessionId)) return Promise.reject(new Error('Pinned session is archived'))
    const existing = this.managed.get(sessionId)
    if (existing && ctx.agents.get(sessionId as SessionId) === existing.handle.agent) {
      if (isSessionArchived(ctx, sessionId, existing.handle.agent.session.header)) {
        return Promise.reject(new Error('Pinned session is archived'))
      }
      return Promise.resolve(existing)
    }
    if (existing) this.managed.delete(sessionId)
    const inflight = this.opening.get(sessionId)
    if (inflight) return inflight
    const task = this.attachPinnedSession(sessionId).finally(() => this.opening.delete(sessionId))
    this.opening.set(sessionId, task)
    return task
  }

  private async attachPinnedSession(sessionId: string): Promise<ManagedSession> {
    const { ctx, signal } = this.deps
    let lastError: unknown
    for (let attempt = 0; attempt <= RESUME_OWNERSHIP_RETRY_MS.length; attempt++) {
      const live = ctx.agents.get(sessionId as SessionId)
      if (isSessionArchived(ctx, sessionId, live?.session.header)) throw new Error('Pinned session is archived')
      if (live) {
        const entry: ManagedSession = { sessionId, handle: { agent: live, dispose: async () => {} }, kind: 'pinned' }
        this.managed.set(sessionId, entry)
        return entry
      }
      try {
        const handle = await ctx.agents.resume({
          resumeSessionId: sessionId as SessionId,
          agentOptions: ctx.agentDefaultModel.currentSelection(),
          signal,
        })
        if (isSessionArchived(ctx, sessionId, handle.agent.session.header)) {
          await handle.dispose().catch(() => {})
          throw new Error('Pinned session is archived')
        }
        const entry: ManagedSession = { sessionId, handle, kind: 'pinned' }
        this.managed.set(sessionId, entry)
        return entry
      } catch (error) {
        lastError = error
        if (attempt < RESUME_OWNERSHIP_RETRY_MS.length && isOwnedWriteHandleError(error)) {
          await sleep(RESUME_OWNERSHIP_RETRY_MS[attempt], undefined, { signal })
          continue
        }
        throw error
      }
    }
    throw lastError
  }

  private autoSessionKey(accountId: string, peerId: string): string {
    return createHash('sha256').update(JSON.stringify(['auto-v1', accountId, peerId])).digest('hex')
  }

  private openAutoSession(accountId: string, peerId: string): Promise<ManagedSession> {
    const key = this.autoSessionKey(accountId, peerId)
    const savedId = this.deps.autoSessionIdStore?.get(key) ?? this.autoSessions.get(key)
    if (savedId) {
      const existing = this.managed.get(savedId)
      if (existing && !isSessionArchived(this.deps.ctx, savedId, existing.handle.agent.session.header)) {
        return Promise.resolve(existing)
      }
    }
    const openKey = `auto:${key}`
    const inflight = this.opening.get(openKey)
    if (inflight) return inflight
    const task = this.attachAutoSession(accountId, key, savedId).finally(() => this.opening.delete(openKey))
    this.opening.set(openKey, task)
    return task
  }

  private async attachAutoSession(accountId: string, mappingKey: string, existingId?: string): Promise<ManagedSession> {
    const { ctx, signal } = this.deps
    const cwd = await (this.deps.workspaceDir ? this.deps.workspaceDir() : channelWorkspace())
    const selection = ctx.agentDefaultModel.currentSelection()

    const setup = (agentCtx: Context, agent: Agent) => {
      if (agentCtx.systemPrompt) {
        agentCtx.systemPrompt.section({
          name: CLAWBOT_PROMPT_SECTION,
          order: -1100,
          text: CLAWBOT_SYSTEM_PROMPT,
          complete: true,
          interpolate: false,
        })
        agentCtx.systemPrompt.suppressRuntimeContext?.()
      }
      if (this.deps.installAgentTools) {
        const installed = this.deps.installAgentTools(accountId, agentCtx, () => {
          const active = this.activeBySession.get(agent.id)
          return active?.accountId === accountId
        })
        if (installed) {
          this.consumerTools.set(agent, installed.has)
          agentCtx.effect?.(() => () => {
            if (this.consumerTools.get(agent) === installed.has) this.consumerTools.delete(agent)
            installed.dispose()
          }, 'dsh-weixin: remove account business tools')
        }
      }
    }

    let handle: AgentHandle | undefined
    let detach: (() => Promise<void>) | undefined
    let sessionId = existingId

    if (sessionId && !isSessionArchived(ctx, sessionId)) {
      const live = ctx.agents.get(sessionId as SessionId)
      if (live) {
        if (!isSessionArchived(ctx, sessionId, live.session.header)) {
          restrictWeixinAgent(live, true)
          handle = { agent: live, dispose: async () => {} }
        }
      } else {
        try {
          handle = await ctx.agents.resume({
            resumeSessionId: sessionId as SessionId,
            agentOptions: selection,
            setup,
            signal,
          })
          if (isSessionArchived(ctx, sessionId, handle.agent.session.header)) {
            await handle.dispose().catch(() => {})
            handle = undefined
          }
        } catch (error) {
          if (!isMissingSessionError(error, sessionId) && !isArchivedError(error)) throw error
        }
      }
    }

    if (!handle) {
      sessionId = randomUUID() as SessionId
      handle = await ctx.agents.create({
        sessionId: sessionId as SessionId,
        meta: { cwd, agentPreset: WEIXIN_RESTRICTED_PRESET },
        agentOptions: selection,
        setup,
        signal,
      })
      this.autoSessions.set(mappingKey, sessionId)
      await this.deps.autoSessionIdStore?.set(mappingKey, sessionId)
    }

    const entry: ManagedSession = { sessionId: handle.agent.id, handle, kind: 'auto', detach }
    this.managed.set(entry.sessionId, entry)
    return entry
  }

  async clearAccount(accountId: string): Promise<void> {
    for (const [sessionId, pending] of this.pendingBySession.entries()) {
      for (const [msgId, item] of pending.entries()) {
        if (item.accountId === accountId) pending.delete(msgId)
      }
      if (pending.size === 0) this.pendingBySession.delete(sessionId)
    }
    for (const [sessionId, active] of this.activeBySession.entries()) {
      if (active.accountId === accountId) {
        active.typing?.abort()
        this.activeBySession.delete(sessionId)
      }
    }
    this.accountActiveTurns.delete(accountId)
    const waiters = this.accountIdleWaiters.get(accountId)
    if (waiters) {
      this.accountIdleWaiters.delete(accountId)
      for (const resolve of waiters) resolve()
    }
  }

  async dispose(): Promise<void> {
    for (const detach of this.detachers) detach()
    this.detachers.length = 0
    for (const active of this.activeBySession.values()) active.typing?.abort()
    this.activeBySession.clear()
    this.pendingBySession.clear()
    await Promise.allSettled([...this.managed.values()].flatMap(item => [
      item.handle.dispose(),
      item.detach?.(),
    ]))
    this.managed.clear()
  }
}
