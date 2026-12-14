/** Native DSH 0.3 Satori adapter for owner-only Weixin direct messages. */

import { setTimeout as sleep } from 'node:timers/promises'
import { h, type Element } from '@deepseek-ai/satori-element'
import {
  Adapter,
  PlatformError,
  type ChatRef,
  type InboundMessage,
  type Mode,
  type PrepareContext,
  type ResolvedResource,
  type ResourceKind,
  type ResourceRef,
  type SendContext,
  type SentPart,
  type Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import type { Context } from '@deepseek-ai/cordis'
import { createHash, randomUUID } from 'node:crypto'
import { Journal, type Batch, type Original } from './journal.js'
import { MediaPrefetch } from './prefetch.js'
import { Delivery } from './delivery.js'
import { installActivity } from './activity.js'
import { installResources, type ResourceRewriter } from './resources.js'
import { resolveQuote } from './text.js'
import type { ImMessageKey, ImChatKey } from '@deepseek-ai/dsh-im'
import {
  weixinMediaMode,
  uploadWeixinMedia,
  sendWeixinMediaPayload,
  createMediaReceiver,
  type WeixinMediaPayload,
  type MediaTypes,
} from './media.js'
import { ExpiredCredentialError, getUpdates, notifyLifecycle, sendText, type Auth } from '../ilink.js'

export const DEFAULT_DEBOUNCE_MS = 3500

/** Configuration passed by the Weixin account connector. */
export interface WeixinConfig extends Auth {
  /** Account identity used for the stable Satori login id. */
  botId: string
  /** Only this user may create inbound chats or receive outbound messages. */
  ownerId: string
  progress?: boolean
  resourceDir?: string
  journalPath?: string
  debounceMs?: number
  attachmentDebounceMs?: number
  voiceDebounceMs?: number
  maxDebounceMs?: number
  errorNotices?: boolean
  mediaDownload?: { timeoutMs: number; idleTimeoutMs: number }
  replies?: [string, string][]
  cursor?: string
}

function sourceText(message: Original) {
  return (message.item_list ?? [])
    .map((i) => i.text_item?.text ?? i.voice_item?.text ?? i.file_item?.file_name ?? '')
    .filter(Boolean)
    .join('\n')
}

/** Weixin iLink adapter. It deliberately exposes only the account owner's direct chat. */
export class WeixinBot extends Adapter<WeixinConfig, { media: Mode<MediaTypes> }> {
  readonly modes = { media: weixinMediaMode }
  readonly modeOrder = ['media'] as const
  private activity?: ReturnType<typeof installActivity>

  private rewrite?: ResourceRewriter
  private journal?: Journal
  private delivery?: Delivery
  private prefetch?: MediaPrefetch
  private abort?: AbortController
  private polling?: Promise<void>
  private readonly contextTokens = new Map<string, string>()

  constructor(ctx: Context, config: WeixinConfig) {
    super(ctx, config, { id: `weixin:${config.botId}`, platform: 'weixin' })
    this.contextTokens = new Map(config.replies)
    this.selfId = config.botId
    this.user = { id: config.botId, name: 'Weixin bot', isBot: true }
  }

  override async upload(_ref: ResourceRef, _scope: string, _ctx: PrepareContext): Promise<ResolvedResource> {
    return uploadWeixinMedia(this.config, this.config.ownerId, _ref, _scope, _ctx)
  }

  override resourceScope(target: Target, _kind: ResourceKind): string {
    return target.chat.id
  }

  override classify(error: unknown): PlatformError {
    if (error instanceof PlatformError) return error
    return new PlatformError('retryable', error instanceof Error ? error.message : String(error), {
      cause: error,
    })
  }

  override async sendPayload(payload: unknown, target: Target, ctx: SendContext): Promise<SentPart> {
    this.assertOwnerTarget(target)
    if (!this.abort || !this.isActive)
      throw new PlatformError('invalid', '微信机器人不在线', { published: 'no' })
    const part = payload as WeixinMediaPayload
    const ref = (target.referrer as { messageId?: string } | undefined)?.messageId
    const token = ref ? this.contextTokens.get(ref) : Array.from(this.contextTokens.values()).at(-1)
    if (!token) throw new PlatformError('invalid', '请先在微信向机器人发送消息。', { published: 'no' })
    const signal = AbortSignal.any(
      [this.abort?.signal, ctx.options.signal].filter((s): s is AbortSignal => !!s),
    )
    signal.throwIfAborted()
    const key = ctx.options.idempotencyKey
    const clientId =
      'dsh-' +
      (key
        ? createHash('sha256')
            .update(JSON.stringify([this.id, target.chat.id, key, ctx.index]))
            .digest('hex')
            .slice(0, 32)
        : randomUUID())
    let id = clientId
    if (part.type === 'media') {
      id = await sendWeixinMediaPayload(
        this.config,
        this.config.ownerId,
        {
          to: target.chat.id,
          contextToken: token,
          clientId,
          runId: this.activity?.getRunId(target.chat.id),
        },
        part,
        signal,
        () => signal.throwIfAborted(),
      )
    } else {
      if (!part.text?.trim()) throw new PlatformError('invalid', '微信消息不能为空', { published: 'no' })
      id = await sendText(this.config, target.chat.id, part.text, token, signal, {
        clientId,
        runId: this.activity?.getRunId(target.chat.id),
      })
    }
    return { id, kind: part.type === 'media' ? part.kind : 'text', time: Date.now() }
  }

  private cleanup?: Promise<void>

  override async stop(): Promise<void> {
    if (!this.isActive) return this.disconnect()
    return super.stop()
  }

  override async connect(): Promise<void> {
    if (this.abort || this.cleanup) await this.disconnect()
    try {
      this.startIntake()
    } catch (error) {
      await this.disconnect()
      throw error
    }
  }

  private startIntake() {
    if (!this.config.ownerId || !this.config.botId || !this.config.token) {
      throw new Error('Weixin requires botId, ownerId, and token')
    }
    const journal = (this.journal = new Journal(
      this.config.journalPath ?? ':memory:',
      this.config.ownerId,
      this.config.botId,
      this.config.cursor,
    ))
    for (const [id, token] of journal.replies()) this.contextTokens.set(id, token)
    while (this.contextTokens.size > 128) this.contextTokens.delete(this.contextTokens.keys().next().value!)
    const controller = (this.abort = new AbortController())
    const prefetch = (this.prefetch = new MediaPrefetch(
      createMediaReceiver(this.config.mediaDownload),
      controller.signal,
    ))
    prefetch.warm(journal.pending())
    this.delivery = new Delivery(
      journal,
      this.config.debounceMs ?? DEFAULT_DEBOUNCE_MS,
      {
        warm: (messages) => prefetch.warm(messages),
        busy: () => {
          const im = this.ctx.get('im')
          const chat = (this.id + '|' + this.config.ownerId) as ImChatKey
          return !!im?.sessions
            ?.list({ owner: 'dispatcher', chat })
            .some(
              (s) => im.activity.running(s.sessionId) || im.agentHost.live(s.sessionId)?.status === 'running',
            )
        },
        stage: (id) => {
          const im = this.ctx.get('im')
          if (!im?.store) return 'idle'
          const state = im.store.state((this.id + '|' + id) as ImMessageKey)
          if (state?.dispatch === 'pending') return 'busy'
          if (state?.outcome?.kind !== 'handled') return 'interrupted'
          for (const session of state.outcome.sessions ?? []) {
            if (im.agentHost.live(session)?.status === 'running' || im.activity.running(session))
              return 'busy'
            if (!im.agentHost.live(session) || im.activity.current(session)?.status === 'cancelled')
              return 'interrupted'
          }
          return 'idle'
        },
        deliver: async (batch) => {
          await this.deliverBatch(batch, controller.signal, prefetch)
          prefetch.release(batch.originals)
        },
        failed: () => {
          controller.abort()
          this.activity?.dispose()
          this.offline(new Error('微信收件记录保存失败，已停止接收。请检查本地存储后重新启用。'))
          queueMicrotask(() => {
            if (this.abort === controller) void this.disconnect()
          })
        },
        retry: () => this.ctx.logger.warn('Weixin delivery failed, retrying the same event'),
      },
      this.config,
    )
    if (this.config.resourceDir) this.rewrite = installResources(this, this.config.resourceDir, journal)
    this.activity = installActivity(
      this.ctx,
      this.id,
      this.config,
      (id) => this.contextTokens.get(id),
      this.config.progress,
      this.config.errorNotices,
    )
    void notifyLifecycle(this.config, true, this.abort.signal).catch(() => {})
    this.online()
    this.delivery.accept([])
    this.polling = this.poll(controller.signal, journal, this.delivery)
  }

  override disconnect(): Promise<void> {
    return (this.cleanup ??= this.shutdown().finally(() => {
      this.cleanup = undefined
    }))
  }

  private async shutdown() {
    this.activity?.dispose()
    this.activity = undefined
    this.abort?.abort()
    await this.polling?.catch(() => {})
    await Promise.all([this.delivery?.stop(), this.prefetch?.stop()])
    this.prefetch = undefined
    this.rewrite?.dispose()
    this.journal?.close()
    this.journal = undefined
    this.delivery = undefined
    this.rewrite = undefined
    if (this.abort) await notifyLifecycle(this.config, false, AbortSignal.timeout(2500)).catch(() => {})
    this.abort = undefined
    this.polling = undefined
  }

  private assertOwnerTarget(target: Target): void {
    if (target.chat.type !== 'direct' || target.chat.id !== this.config.ownerId) {
      throw new PlatformError('permission', 'Weixin adapter only sends to the configured owner')
    }
  }

  private async deliverBatch({ id, originals }: Batch, signal: AbortSignal, prefetch: MediaPrefetch) {
    const im = this.ctx.get('im')
    if (im?.store?.event(this.id + '|' + id)) return
    const chat: ChatRef = { id: this.config.ownerId, type: 'direct' }
    prefetch.warm(originals)
    const parts: Element[] = []
    let quote: ReturnType<typeof resolveQuote>
    for (const message of originals) {
      signal.throwIfAborted()
      if (parts.length) parts.push(h.text('\n'))
      quote = resolveQuote(message.item_list ?? [], (originalId) => {
        const sameBatch = originals.find((o) => o.message_id === originalId)
        if (sameBatch) return sourceText(sameBatch)

        const old = im?.history.get((this.id + '|' + originalId) as ImMessageKey)
        if (old?.chat.bot === this.id && old.chat.ref.type === 'direct' && old.chat.ref.id === chat.id) {
          const sources = (old.referrer as { sources?: [string, string][] } | undefined)?.sources
          return sources?.find(([key]) => key === originalId)?.[1] ?? old.text
        }
      })
      if (quote && originals.length > 1) parts.push(h.text('（引用 ' + quote.text + '）\n'))
      const elements = await prefetch.get(message).catch(() => {
        signal.throwIfAborted()
        return [h.text('[附件暂不可用]')]
      })
      const prepared =
        this.rewrite && elements.some((e) => e.type !== 'text')
          ? await this.rewrite(elements).catch(() =>
              elements.map((e) => (e.type === 'text' ? e : h.text('[附件暂不可用]'))),
            )
          : elements
      parts.push(...prepared)
    }
    signal.throwIfAborted()
    const last = originals.at(-1)!
    const single = originals.length === 1
    const inbound: InboundMessage = {
      id,
      chat,
      aliases: originals.slice(0, -1).map((m) => m.message_id),
      sender: { id: this.config.ownerId, role: 'owner' },
      content: h('message', {}, ...parts) as Element<'message'>,
      mentions: { self: false, all: false, users: [] },
      time:
        Number.isSafeInteger(last.create_time_ms) && last.create_time_ms! > 0
          ? last.create_time_ms!
          : Date.now(),
      ...(single && quote
        ? {
            quote: {
              id: quote.id || 'inline-' + id,
              content: h('message', {}, h.text(quote.text)) as Element<'message'>,
            },
          }
        : {}),
      referrer: {
        messageId: id,
        ...(single ? {} : { sources: originals.map((m) => [m.message_id, sourceText(m).slice(0, 512)]) }),
        approvalText: single && last.item_list?.length === 1 && last.item_list[0]?.type === 1 && !quote,
      },
    }
    this.contextTokens.delete(id)
    this.contextTokens.set(id, last.context_token)
    if (this.contextTokens.size > 128) this.contextTokens.delete(this.contextTokens.keys().next().value!)
    await this.receive(this.session({ type: 'message', id, timestamp: inbound.time, message: inbound }))
    if (im?.store && !im.store.event(this.id + '|' + id)) throw new Error('No durable IM receipt')
  }

  private async poll(signal: AbortSignal, journal: Journal, delivery: Delivery): Promise<void> {
    let timeout = 35_000
    let failures = 0
    while (!signal.aborted) {
      try {
        const update = await getUpdates(this.config, journal.cursor, timeout, signal)
        if (signal.aborted) return
        if (update.longpolling_timeout_ms && update.longpolling_timeout_ms > 0) {
          timeout = Math.min(120_000, Math.max(5000, update.longpolling_timeout_ms + 5000))
        }
        if (failures) this.online()
        delivery.accept(update.msgs ?? [], update.get_updates_buf)
        if (signal.aborted) return
        failures = 0
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof Error && error.name === 'TimeoutError') continue
        failures++
        if (error instanceof ExpiredCredentialError) {
          this.offline(error)
          this.ctx.logger.error(`[${this.id}] Weixin credentials expired`)
          await sleep(3600_000, undefined, { signal }).catch(() => {})
          continue
        }
        if (failures >= 3) this.offline(new Error('微信连接中断，正在重试'))
        this.ctx.logger.warn(
          `[${this.id}] iLink polling failed (${error instanceof Error ? error.name : 'unknown'})`,
        )
        await sleep(failures >= 3 ? 30_000 : 2000, undefined, { signal }).catch(() => {})
      }
    }
  }
}

export default WeixinBot
