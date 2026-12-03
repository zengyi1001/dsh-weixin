import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { CredentialKey } from '@deepseek-ai/dsh-credentials'
import type { SessionId, UserMessage } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { ExpiredCredentialError, getUpdates, sendText, sendTyping, typingTicket, type Auth, type InboundMessage } from './ilink.js'
import { admitWeixinMessage } from './attachments.js'
import { OwnerInteraction } from './owner.js'
import { registerWeixinTools, type Destination } from './tools.js'

interface RuntimeState {
  cursor: string
  sessions: Record<string, string>
  seen: string[]
  ownerContext?: string
  ownerBinding?: string
}

interface Chat {
  handle: AgentHandle
  pending: Map<string, string>
  turn?: { number: number; contextToken?: string; text?: string; scheduled?: boolean; typing?: AbortController }
  outgoing: Promise<void>
}

export interface ChatOptions {
  ownerInteractions: boolean
  ownerScheduledPush: boolean
  ownerWorkspace?: string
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

export async function runChats(ctx: Context, auth: Auth, signal: AbortSignal, options: ChatOptions): Promise<void> {
  const key = accountKey(auth)
  const record = await ctx.credentials.readRecord(key)
  const saved = record?.kind === 'grant' ? record.payload as Partial<RuntimeState> : undefined
  const state: RuntimeState = {
    cursor: saved?.cursor ?? '',
    sessions: Object.assign(Object.create(null) as Record<string, string>, saved?.sessions),
    seen: saved?.seen ?? [],
    ownerContext: auth.ownerId && saved?.ownerBinding === ownerBinding(auth) ? saved.ownerContext : undefined,
  }
  const bySender = new Map<string, Chat>()
  const bySession = new Map<string, { sender: string; chat: Chat }>()
  const interaction = new OwnerInteraction(signal)
  const detachSchedule = ctx.on('schedule/resolve-agent', async (sessionId, next) => {
    const owner = auth.ownerId
    if (!options.ownerScheduledPush || !owner || state.sessions[sessionKey(owner)] !== sessionId) return next()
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
              cursor, sessions: { ...state.sessions }, seen,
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
    await Promise.allSettled(chats.flatMap(chat => [chat.handle.dispose(), chat.outgoing]))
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
    const key = sessionKey(sender)
    const existing = state.sessions[key]
    const selection = ctx.agentDefaultModel.currentSelection()
    const isOwner = sender === auth.ownerId && options.ownerInteractions
    function setup(agentCtx: Context, agent: Agent): void {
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
    if (existing) {
      try {
        handle = await ctx.agents.resume({ resumeSessionId: existing as SessionId, agentOptions: selection, setup, signal })
      } catch (error) {
        if (!(error instanceof Error && error.name === 'SessionPersistenceNotFoundError')) throw error
      }
    }
    if (!handle) {
      const sessionId = randomUUID() as SessionId
      // A session without cwd cannot be cold-activated by the Web session controller.
      // Scheduled work must reuse the restricted Agent owned by this channel.
      handle = await ctx.agents.create({ sessionId, agentOptions: selection, setup, signal })
      state.sessions[key] = sessionId
    }
    const chat: Chat = { handle, pending: new Map(), outgoing: Promise.resolve() }
    bySender.set(sender, chat)
    bySession.set(handle.agent.id, { sender, chat })
    return chat
  }
}

function* splitText(text: string): Iterable<string> {
  const characters = Array.from(text)
  for (let start = 0; start < characters.length; start += 2000) {
    yield characters.slice(start, start + 2000).join('')
  }
}
