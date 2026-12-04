import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { CredentialKey } from '@deepseek-ai/dsh-credentials'
import { SessionLogOffset, type SessionEvent, type SessionId, type UserMessage } from '@deepseek-ai/dsh-session'
import { buildForkSeed } from '@deepseek-ai/dsh-session/fork'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { chmod, mkdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { ExpiredCredentialError, getUpdates, sendText, sendTyping, typingTicket, type Auth, type InboundMessage } from './ilink.js'
import { admitWeixinMessage } from './attachments.js'
import { OwnerInteraction } from './owner.js'
import type { WeixinSettings } from './settings.js'
import { registerWeixinTools, type Destination } from './tools.js'

interface RuntimeState {
  cursor: string
  sessions: Record<string, string>
  aliases?: Record<string, string>
  seen: string[]
  ownerContext?: string
  ownerBinding?: string
}

interface Chat {
  handle: AgentHandle
  detach?: () => Promise<void>
  pending: Map<string, string>
  turn?: {
    number: number
    contextToken?: string
    text?: string
    scheduled?: boolean
    settings?: WeixinSettings
    typing?: AbortController
  }
  outgoing: Promise<void>
}

export interface ChatOptions {
  ownerInteractions: boolean
  ownerScheduledPush: boolean
  ownerWorkspace?: string
}

export const ALLOWED_WEIXIN_TOOLS = new Set([
  'weixin_send_document', 'weixin_ask_owner', 'weixin_schedule_report',
  'weixin_read_workspace_text', 'weixin_create_workspace_text', 'weixin_send_workspace_file',
])
const WEIXIN_RESTRICTED_PRESET = 'dsh-weixin-restricted'
const restrictedAgents = new WeakSet<Agent>()

export function restrictWeixinAgent(agent: Agent): void {
  if (restrictedAgents.has(agent)) return
  restrictedAgents.add(agent)
  agent.ctx.tools.restrict({ allow: [] })
  agent.ctx.tools.guard(exec => exec.agent === agent && !ALLOWED_WEIXIN_TOOLS.has(exec.name)
    ? { reason: 'This session is limited to Weixin channel tools' }
    : undefined)
}

export async function channelWorkspace(): Promise<string> {
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  const directory = resolve(dshHome, 'weixin', 'workspace')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await chmod(directory, 0o700)
  return realpath(directory)
}

function accountKey(auth: Auth): CredentialKey {
  const account = createHash('sha256').update(auth.botId || auth.token).digest('hex')
  return `dsh-weixin/account-${account}` as CredentialKey
}

function ownerBinding(auth: Auth): string {
  return createHash('sha256').update(JSON.stringify([auth.ownerId, auth.token])).digest('hex')
}

export async function ownerDestination(ctx: Context, auth: Auth): Promise<Destination | undefined> {
  if (!auth.ownerId) return undefined
  const record = await ctx.credentials.readRecord(accountKey(auth))
  const saved = record?.kind === 'grant' ? record.payload as Partial<RuntimeState> : undefined
  return saved?.ownerBinding === ownerBinding(auth) && saved.ownerContext ? { to: auth.ownerId, contextToken: saved.ownerContext } : undefined
}

export async function runChats(
  ctx: Context, auth: Auth, signal: AbortSignal, options: ChatOptions, getSettings: () => WeixinSettings,
): Promise<void> {
  const channelCwd = await channelWorkspace()
  const key = accountKey(auth)
  const record = await ctx.credentials.readRecord(key)
  const saved = record?.kind === 'grant' ? record.payload as Partial<RuntimeState> : undefined
  const state: RuntimeState = {
    cursor: saved?.cursor ?? '',
    sessions: Object.assign(Object.create(null) as Record<string, string>, saved?.sessions),
    aliases: Object.assign(Object.create(null) as Record<string, string>, saved?.aliases),
    seen: saved?.seen ?? [],
    ownerContext: auth.ownerId && saved?.ownerBinding === ownerBinding(auth) ? saved.ownerContext : undefined,
  }
  const bySender = new Map<string, Chat>()
  const bySession = new Map<string, { sender: string; chat: Chat }>()
  const interaction = new OwnerInteraction(signal)
  const detachSchedule = ctx.on('schedule/resolve-agent', async (sessionId, next) => {
    const owner = auth.ownerId
    if (!options.ownerScheduledPush || !owner || (state.sessions[sessionKey(owner)] !== sessionId
      && state.aliases?.[sessionId] !== state.sessions[sessionKey(owner)])) return next()
    signal.throwIfAborted()
    const chat = bySender.get(owner)
    if (!chat || !state.ownerContext) throw new Error('The Weixin scheduled-message session is not ready')
    return chat.handle.agent
  }, { prepend: true })
  const detachClaimed = ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
    const chat = bySession.get(agent.id)?.chat
    const active = chat?.turn
    if (!chat || active?.number !== turn) return
    const contextToken = chat.pending.get(message.id)
    if (contextToken) {
      active.contextToken = contextToken
      chat.pending.delete(message.id)
      if (!active.typing) {
        active.typing = new AbortController()
        const sender = bySession.get(agent.id)?.sender
        if (sender) void showTyping(sender, contextToken, active.typing.signal)
      }
    } else if (options.ownerScheduledPush && bySession.get(agent.id)?.sender === auth.ownerId
      && (message.source as { kind: string }).kind === 'schedule') {
      active.contextToken = state.ownerContext
      active.scheduled = true
    }
    if (active.contextToken && !active.settings) {
      active.settings = getSettings()
      // DSH captures the model selection immediately after claiming the input.
      agent.model.select(active.settings.model ?? ctx.agentDefaultModel.currentSelection())
    }
  })
  const detachDiscarded = ctx.on('agent/inbox/discarded', ({ agent, message }) => {
    bySession.get(agent.id)?.chat.pending.delete(message.id)
  })
  const detach = ctx.on('session/event', (session, event) => {
    const entry = bySession.get(session.id)
    if (!entry || signal.aborted) return
    const { sender, chat } = entry
    switch (event.type) {
      case 'turn/start':
        chat.turn = { number: event.data.turn }
        break
      case 'assistant/message': {
        const turn = chat.turn
        if (turn?.number !== event.data.turn || !turn.contextToken || event.data.interrupted) break
        turn.text = event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
        break
      }
      case 'turn/end': {
        const turn = chat.turn
        if (turn?.number !== event.data.turn) break
        turn.typing?.abort()
        chat.turn = undefined
        if (!turn.contextToken) break
        const { contextToken } = turn
        const success = ['completed', 'max-tokens'].includes(event.data.reason.kind)
        const text = (success ? turn.text?.trim() : '这条消息未能处理，请检查 DSH 的模型设置后重试。')
        if (text) {
          chat.outgoing = chat.outgoing.then(async () => {
            for (const chunk of splitText(text)) await sendText(auth, sender, chunk, contextToken, signal)
          }).catch(() => {
            if (!signal.aborted) ctx.logger.warn('dsh-weixin: Weixin reply delivery failed')
          })
        }
        break
      }
    }
  })
  let backoff = 1000
  let requestTimeout = 40_000
  try {
    if (options.ownerScheduledPush && auth.ownerId && state.ownerContext && state.sessions[sessionKey(auth.ownerId)]) {
      await openChat(auth.ownerId).catch(() => {
        if (!signal.aborted) ctx.logger.warn('dsh-weixin: failed to restore the owner scheduled-message session')
      })
    }
    while (!signal.aborted) {
      try {
        const updates = await getUpdates(auth, state.cursor, requestTimeout, signal)
        const previousCursor = state.cursor
        for (const message of updates.msgs ?? []) {
          signal.throwIfAborted()
          await enqueue(message)
        }
        const seen = state.seen.slice(-2000)
        const cursor = updates.get_updates_buf ?? previousCursor
        if (cursor !== previousCursor || (updates.msgs?.length ?? 0) > 0) {
          await ctx.credentials.modifyRecord(key, async () => ({
            kind: 'grant', payload: {
              cursor, sessions: { ...state.sessions }, aliases: { ...state.aliases }, seen,
              ...(state.ownerContext ? { ownerContext: state.ownerContext, ownerBinding: ownerBinding(auth) } : {}),
            },
          }))
        }
        state.cursor = cursor
        state.seen = seen
        if (updates.longpolling_timeout_ms && updates.longpolling_timeout_ms > 0) {
          requestTimeout = Math.min(updates.longpolling_timeout_ms + 5000, 120_000)
        }
        backoff = 1000
      } catch (error) {
        if (signal.aborted) break
        if (error instanceof ExpiredCredentialError) throw error
        if (backoff === 1000) ctx.logger.warn('dsh-weixin: Weixin message polling or dispatch failed; retrying')
        await sleep(backoff, undefined, { signal })
        backoff = Math.min(backoff * 2, 30_000)
      }
    }
  } finally {
    detach()
    detachClaimed()
    detachDiscarded()
    detachSchedule()
    const chats = [...bySender.values()]
    await Promise.allSettled(chats.flatMap(chat => [chat.handle.dispose(), chat.outgoing, chat.detach?.()]))
  }

  async function showTyping(to: string, contextToken: string, turnSignal: AbortSignal): Promise<void> {
    const active = AbortSignal.any([signal, turnSignal])
    let ticket: string | undefined
    try {
      ticket = await typingTicket(auth, to, contextToken, active)
      if (!ticket) return
      while (!active.aborted) {
        await sendTyping(auth, to, ticket, true, active)
        await sleep(5000, undefined, { signal: active })
      }
    } catch { /* Typing does not affect message delivery. */ }
    finally {
      if (ticket && !signal.aborted) await sendTyping(auth, to, ticket, false, signal).catch(() => {})
    }
  }

  async function enqueue(message: InboundMessage): Promise<void> {
    const sender = message.from_user_id
    const contextToken = message.context_token
    if (!sender || !contextToken || message.group_id || (message.message_type !== undefined && message.message_type !== 1)) return
    const id = message.message_id == null ? undefined : String(message.message_id)
    if (id && state.seen.includes(id)) return
    if (sender === auth.ownerId) {
      state.ownerContext = contextToken
      const text = message.item_list?.filter(item => item.type === 1).map(item => item.text_item?.text).join('\n').trim()
      if (text && interaction.answer(text)) {
        if (id) state.seen.push(id)
        return
      }
    }
    const content = await admitWeixinMessage(ctx, message, signal)
    if (content.length === 0) return
    const chat = bySender.get(sender) ?? await openChat(sender)
    signal.throwIfAborted()
    if (chat.pending.size >= 20) {
      const current = chat
      current.outgoing = current.outgoing.then(() => sendText(auth, sender, '待处理消息较多，请稍后重试。', contextToken, signal)).catch(() => {})
    } else {
      const messageId = randomUUID() as UserMessage['id']
      chat.pending.set(messageId, contextToken)
      try {
        chat.handle.agent.followup({ id: messageId, role: 'user', content, source: { kind: 'user' } })
      } catch (error) {
        chat.pending.delete(messageId)
        throw error
      }
    }
    if (id) state.seen.push(id)
  }

  function sessionKey(sender: string): string {
    if (sender !== auth.ownerId || !options.ownerInteractions) return sender
    return `owner-${createHash('sha256').update(JSON.stringify(['private-session-v1', sender, options.ownerWorkspace])).digest('hex')}`
  }

  async function openChat(sender: string): Promise<Chat> {
    const mappingKey = sessionKey(sender)
    const existing = state.sessions[mappingKey]
    const selection = getSettings().model ?? ctx.agentDefaultModel.currentSelection()
    const isOwner = sender === auth.ownerId && options.ownerInteractions
    function setup(agentCtx: Context, agent: Agent): void {
      agentCtx.systemPrompt.section({
        name: 'dsh-weixin:instructions',
        order: -1100,
        text: () => bySession.get(agent.id)?.chat.turn?.settings?.prompt ?? '',
        interpolate: false,
      })
      const destination = (): Destination | undefined => {
        const token = bySession.get(agent.id)?.chat.turn?.contextToken
        return token ? { to: sender, contextToken: token } : undefined
      }
      registerWeixinTools(agentCtx, agent, auth, destination, signal, isOwner, options.ownerWorkspace,
        options.ownerScheduledPush, () => bySession.get(agent.id)?.chat.turn?.scheduled === true)
      if (isOwner) {
        interaction.install(agentCtx, agent, () => {
          const target = destination()
          return target ? (text, requestSignal) => sendText(auth, target.to, text, target.contextToken, requestSignal) : undefined
        })
      }
    }
    let handle: AgentHandle | undefined
    let detach: (() => Promise<void>) | undefined
    const legacySeed = existing ? await readForkSeed(ctx, existing as SessionId, signal) : undefined
    if (existing) {
      if (!legacySeed) {
        const live = ctx.agents.get(existing as SessionId)
        if (live) {
          restrictWeixinAgent(live)
          const fiber = live.ctx.plugin({ name: 'dsh-weixin-session-attachment', apply: agentCtx => setup(agentCtx, live) })
          try {
            await fiber
            signal.throwIfAborted()
            detach = () => fiber.dispose()
          } catch (error) {
            await fiber.dispose().catch(() => {})
            throw error
          }
          handle = { agent: live, dispose: async () => {} }
        } else {
          try {
            handle = await ctx.agents.resume({ resumeSessionId: existing as SessionId, agentOptions: selection, setup, signal })
          } catch (error) {
            if (!(error instanceof Error && error.name === 'SessionPersistenceNotFoundError')) throw error
          }
        }
      }
    }
    if (!handle) {
      const sessionId = randomUUID() as SessionId
      const seed = legacySeed?.seed
      handle = await ctx.agents.create({
        sessionId,
        meta: {
          cwd: channelCwd,
          agentPreset: WEIXIN_RESTRICTED_PRESET,
          ...(seed && legacySeed ? { isSeeded: true, parentSession: legacySeed.sessionId } : {}),
        },
        ...(seed ? { seed: seed.events, inheritedEventCount: seed.inheritedEventCount,
          parentSource: { sessionId: legacySeed!.sessionId, endSeq: seed.inheritedEventCount } } : {}),
        agentOptions: selection, setup, signal,
      })
      if (legacySeed && existing) {
        const aliases = { ...state.aliases }
        for (const [alias, target] of Object.entries(aliases)) {
          if (target === legacySeed.sessionId) aliases[alias] = sessionId
        }
        aliases[legacySeed.sessionId] = sessionId
        try {
          const persistence = ctx.get('sessionPersistence') as { flush?: () => Promise<void> } | undefined
          if (typeof persistence?.flush === 'function') await persistence.flush()
          await ctx.credentials.modifyRecord(key, async () => ({ kind: 'grant', payload: {
            cursor: state.cursor, sessions: { ...state.sessions, [mappingKey]: sessionId }, aliases, seen: state.seen,
            ...(state.ownerContext ? { ownerContext: state.ownerContext, ownerBinding: ownerBinding(auth) } : {}),
          } }))
        } catch (error) {
          await handle.dispose()
          throw error
        }
        state.aliases = aliases
      }
      state.sessions[mappingKey] = sessionId
    }
    const chat: Chat = { handle, detach, pending: new Map(), outgoing: Promise.resolve() }
    bySender.set(sender, chat)
    bySession.set(handle.agent.id, { sender, chat })
    return chat
  }
}

async function readForkSeed(ctx: Context, id: SessionId, signal: AbortSignal): Promise<{
  sessionId: SessionId
  seed?: { events: ReturnType<typeof buildForkSeed>; inheritedEventCount: ReturnType<typeof SessionLogOffset> }
} | undefined> {
  const live = ctx.agents.get(id)
  if (live) {
    if (live.session.header.cwd) return undefined
    const events = live.session.snapshotEvents()
    return { sessionId: id, ...(events.length > 0 ? { seed: makeForkSeed(events) } : {}) }
  }
  const persistence = ctx.get('sessionPersistence') as {
    open?: (id: SessionId, access: 'read', options?: { signal?: AbortSignal }) => Promise<{
      header: { cwd?: string }
      read: (offset?: number, length?: number, options?: { signal?: AbortSignal }) => Promise<{ events: readonly SessionEvent[] }>
      close: () => Promise<void>
    }>
  } | undefined
  if (typeof persistence?.open !== 'function') return undefined
  let reader: Awaited<ReturnType<NonNullable<typeof persistence.open>>>
  try {
    reader = await persistence.open(id, 'read', { signal })
  } catch (error) {
    if (error instanceof Error && error.name === 'SessionPersistenceNotFoundError') return undefined
    throw error
  }
  try {
    if (reader.header.cwd) return undefined
    const { events } = await reader.read(undefined, undefined, { signal })
    signal.throwIfAborted()
    return { sessionId: id, ...(events.length > 0 ? { seed: makeForkSeed(events) } : {}) }
  } finally {
    await reader.close()
  }
}

function makeForkSeed(events: readonly SessionEvent[]): { events: ReturnType<typeof buildForkSeed>; inheritedEventCount: ReturnType<typeof SessionLogOffset> } {
  const boundary = events.at(-1)!.seq
  return { events: buildForkSeed(events, boundary), inheritedEventCount: SessionLogOffset(boundary + 1) }
}

function* splitText(text: string): Iterable<string> {
  const characters = Array.from(text)
  for (let start = 0; start < characters.length; start += 2000) {
    yield characters.slice(start, start + 2000).join('')
  }
}
