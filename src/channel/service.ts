import { Service, type Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { Auth } from '../ilink.js'
import type { AttachmentTarget } from '../media.js'
import type {
  ChannelPermission, ContentKind, ConversationInbox, DeliveryReceipt, DispatchRequest, InteractionContext, RouteTarget,
} from './contract.js'
import { ChannelError, DeliveryQueue, type DeliveryContent } from './delivery.js'
import { SqliteChannelStore, type ExclusiveAccess, type ReceivePermission } from './store.js'
import type { ChannelAccessView, ChannelModeUpdate } from './access-view.js'
import { ChannelAgentTools } from './agent-tools.js'
import { InboxRuntime } from './inbox.js'

const CAPABILITY_ID = /^[a-z][a-z0-9-]{0,31}$/u
const RESERVED_ALIASES = new Set(['approve', 'deny', 'answer', 'roles', 'role', 'use', 'apps'])
const SEND_PERMISSIONS = new Set<ChannelPermission>(['send.text', 'send.file'])
const TARGET_PERMISSIONS = new Set<ChannelPermission>(['inbound.explicit', 'inbound.auto', 'interaction.reply'])

export interface ChannelBinding {
  auth: Auth & { ownerId: string }
  epoch: string
  signal: AbortSignal
  destination(): Promise<AttachmentTarget | undefined>
}

export interface ConsumerRegistration {
  title: string
  version: string
  description?: string
}

export interface AuthorizedCapability {
  plugin: string
  capability: string
  description: string
}

export interface CapabilityRegistration {
  capabilityId: string
  title: string
  description: string
  examples?: string[]
  alias?: string
  repliesWith?: ContentKind[]
}

export interface ChannelAccessRequest {
  targetId?: string
  permissions: ChannelPermission[]
}

type InboundHandler = (request: DispatchRequest, context: InteractionContext) => Promise<void> | void

export interface ConsumerHandle {
  consumerId: string
  registerTarget(spec: CapabilityRegistration, handler: InboundHandler): RouteTarget
  registerCapability(spec: CapabilityRegistration): { targetId: string; inbox: ConversationInbox }
  requestAccess(spec: ChannelAccessRequest): { requestId: string }
  getAccess(): ChannelAccessView['requests']
  registerAgentTools(definitions: readonly ToolDefinition[]): () => void
  getAgentToolAccess(): string | undefined
  getPushAccess(weixinUserId?: string): string | undefined
  sendToOwner(message: DeliveryContent & { idempotencyKey: string; retryIfUnsent?: boolean; targetId?: string; weixinUserId?: string; conversationId?: string }): DeliveryReceipt
  getDelivery(deliveryId: string): DeliveryReceipt | undefined
}

export interface WeixinChannel {
  readonly apiVersion: 1
  registerConsumer(spec: ConsumerRegistration): ConsumerHandle
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    weixinChannel: WeixinChannel
  }
  interface Events {
    /** Whether an authorized business integration forwards native Schedule results for this binding. @mode bail */
    'weixin/schedule-result-forwarding'(): true | undefined
  }
}

interface Installation {
  id: string
  source: string
}

export interface RegisteredTarget {
  target: RouteTarget
  registration: Registration
  handler?: InboundHandler
  alias?: string
}

interface Registration {
  id: string
  source: string
  title: string
  version: string
  signal: AbortSignal
}

function installation(ctx: Context): Installation {
  const loader = ctx.get('loader') as {
    locate(fiber: Context['fiber']): string | undefined
    resolve(id: string): { fiber?: Context['fiber']; disabled: boolean; options: { name: string } }
  } | undefined
  const id = loader?.locate(ctx.fiber)
  const entry = id && loader?.resolve(id)
  if (!id || !entry || !entry.fiber || entry.disabled || !entry.options.name) {
    throw new ChannelError('consumer_unverified', '无法核验调用方的 DSH 插件身份。')
  }
  return { id, source: entry.options.name }
}

function bounded(value: string, length: number, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > length) {
    throw new ChannelError('invalid_registration', `${label}为空或过长。`)
  }
  return value.trim()
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function accountInboxConversationId(binding: ChannelBinding, targetId: string, grantId: string): string {
  return digest(['account-inbox', binding.epoch, binding.auth.ownerId, targetId, grantId])
}

export class WeixinChannelService extends Service implements WeixinChannel {
  readonly apiVersion = 1 as const

  constructor(ctx: Context, private readonly runtime: ChannelRuntime) {
    super(ctx, 'weixinChannel')
  }

  registerConsumer(spec: ConsumerRegistration): ConsumerHandle {
    return this.runtime.register(this.ctx, spec)
  }
}

export class ChannelRuntime {
  inboxSelection?: (epoch: string) => { inboxTargetId?: string; inboxGrantId?: string } | undefined
  allBindings?: () => ChannelBinding[]
  private targetedPushEnabled?: (bindingEpoch: string, weixinUserId: string) => boolean
  private allowImplicitPushRecipient?: () => boolean

  readonly targets = new Map<string, RegisteredTarget>()
  readonly delivery: DeliveryQueue
  readonly inbox: InboxRuntime
  readonly agentTools = new ChannelAgentTools()
  private readonly consumers = new Map<string, Registration>()
  private closing = false
  setTargetedPushEnabled(handler: (bindingEpoch: string, weixinUserId: string) => boolean,
    allowImplicitRecipient?: () => boolean): void {
    this.targetedPushEnabled = handler
    this.allowImplicitPushRecipient = allowImplicitRecipient
  }

  listPlugins(): Array<{ id: string; title: string; inbound: boolean; push: boolean }> {
    return [...this.consumers.values()].map(consumer => ({
      id: consumer.id,
      title: consumer.title,
      inbound: this.agentTools.has(consumer.id),
      push: true,
    }))
  }

  static async open(profileDir: string, binding: () => ChannelBinding | undefined): Promise<ChannelRuntime> {
    if (!isAbsolute(profileDir)) throw new Error('The DSH profile directory is unavailable')
    const directory = join(profileDir, 'dsh-weixin')
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await chmod(directory, 0o700)
    const store = await SqliteChannelStore.open(join(directory, 'channel.sqlite'))
    try {
      await chmod(join(directory, 'channel.sqlite'), 0o600)
      store.recoverOutboundAfterRestart()
      return new ChannelRuntime(store, binding)
    } catch (error) {
      store.close()
      throw error
    }
  }

  constructor(readonly store: SqliteChannelStore, readonly currentBinding: () => ChannelBinding | undefined) {
    this.delivery = new DeliveryQueue(store)
    this.inbox = new InboxRuntime(this)
  }

  async close(): Promise<void> {
    this.closing = true
    this.inbox.close()
    await this.delivery.settle()
    this.store.close()
  }

  register(ctx: Context, spec: ConsumerRegistration): ConsumerHandle {
    if (this.closing) throw new ChannelError('channel_unavailable', '微信通道服务正在停止。')
    const entry = installation(ctx)
    const consumerId = digest([entry.id, entry.source])
    if (this.consumers.has(consumerId)) throw new ChannelError('already_registered', '该插件已经登记微信通道。')
    const abort = new AbortController()
    const consumer = {
      id: consumerId, source: entry.source, title: bounded(spec.title, 80, '插件名称'),
      version: bounded(spec.version, 80, '插件版本'), signal: abort.signal,
    }
    this.store.putConsumer({ consumerId, title: consumer.title, version: consumer.version,
      description: spec.description === undefined ? undefined : bounded(spec.description, 300, '插件说明') })
    this.consumers.set(consumerId, consumer)
    ctx.effect(() => () => {
      abort.abort()
      this.consumers.delete(consumerId)
      for (const [id, route] of this.targets) {
        if (route.registration === consumer) this.targets.delete(id)
      }
    }, 'dsh-weixin: consumer registration')

    return {
      consumerId,
      registerTarget: (target, handler) => {
        if (typeof handler !== 'function') throw new ChannelError('invalid_registration', '能力处理函数无效。')
        return structuredClone(this.registerTarget(consumer, target, handler).target)
      },
      registerCapability: spec => {
        const route = this.registerTarget(consumer, spec)
        return { targetId: route.target.targetId, inbox: this.inbox.forRoute(route) }
      },
      requestAccess: access => this.requestAccess(consumer, access),
      getAccess: () => {
        this.assertCurrent(consumer)
        return this.accessView(false, consumer.id).requests
      },
      registerAgentTools: definitions => {
        this.assertCurrent(consumer)
        const dispose = this.agentTools.register(consumer.id, definitions)
        ctx.effect(() => dispose, 'dsh-weixin: agent tools')
        return dispose
      },
      getPushAccess: weixinUserId => {
        this.assertCurrent(consumer)
        // In the live multi-account runtime, report access only when this consumer
        // has one concrete, currently active inbox route.  The legacy runtime keeps
        // its historical binding-level push grant.
        if (this.inboxSelection && this.targetedPushEnabled) {
          if (weixinUserId === undefined && this.allowImplicitPushRecipient?.() === false) return undefined
          const bindings = this.bindings().filter(binding => weixinUserId === undefined || binding.auth.ownerId === weixinUserId)
          if (weixinUserId !== undefined && bindings.length !== 1) return undefined
          const routes = bindings.flatMap(binding => {
            const access = this.boundInboxPushAccess(binding, consumer)
            return access ? [access] : []
          })
          return routes.length === 1 ? routes[0].token : undefined
        }
        const binding = this.currentBinding()
        return binding && (weixinUserId === undefined || binding.auth.ownerId === weixinUserId)
          ? this.pushAccess(binding, consumer) : undefined
      },
      getAgentToolAccess: () => {
        this.assertCurrent(consumer)
        const binding = this.currentBinding()
        if (!binding || !this.agentToolAllowed(binding.epoch, consumer.id)) return undefined
        return digest([binding.epoch, this.store.modeSettings(binding.epoch).revision, consumer.id])
      },
      sendToOwner: message => {
        const targeted = message.weixinUserId !== undefined
        if (message.conversationId !== undefined && !targeted) {
          throw new ChannelError('invalid_access', '会话定向发送需要指定微信用户。')
        }
        let binding: ChannelBinding
        if (targeted) {
          if (typeof message.weixinUserId !== 'string' || !message.weixinUserId.trim() || message.weixinUserId.length > 256) {
            throw new ChannelError('invalid_access', '微信用户标识无效。')
          }
          const matches = this.bindings().filter(item => item.auth.ownerId === message.weixinUserId)
          if (matches.length !== 1) {
            throw new ChannelError(matches.length ? 'ambiguous_binding' : 'owner_unbound',
              matches.length ? '微信用户对应多个绑定。' : '找不到对应的微信绑定。')
          }
          binding = matches[0]
          this.assertBinding(binding)
        } else if (this.inboxSelection && this.targetedPushEnabled) {
          if (this.allowImplicitPushRecipient?.() === false) {
            throw new ChannelError('ambiguous_binding', '绑定多个微信账号时，请明确指定微信用户 ID。')
          }
          const eligible = this.bindings().flatMap(item => {
            const resolved = this.boundInboxPushAccess(item, consumer)
            return resolved ? [{ binding: item, resolved }] : []
          })
          if (eligible.length !== 1) {
            throw new ChannelError(eligible.length ? 'ambiguous_binding' : 'permission_denied',
              eligible.length ? '请指定微信用户以选择唯一的已授权收件箱。' : '此插件没有可用的已授权收件箱。')
          }
          binding = eligible[0].binding
        } else {
          binding = this.requireBinding()
        }
        const requestedRoute = message.targetId ? this.targets.get(message.targetId) : undefined
        if (message.targetId && requestedRoute?.registration !== consumer) {
          throw new ChannelError('invalid_access', '发送目标无效。')
        }
        const conversationRoute = () => {
          if (message.conversationId === undefined) return requestedRoute
          const interaction = this.store.getInteraction(message.conversationId)
          if (!interaction || interaction.bindingEpoch !== binding.epoch || interaction.peerId !== binding.auth.ownerId
            || interaction.status !== 'active') {
            throw new ChannelError('invalid_access', '会话不属于此微信用户或已失效。')
          }
          const route = typeof interaction.targetId === 'string' ? this.targets.get(interaction.targetId) : undefined
          if (!route || route.registration !== consumer || (requestedRoute && requestedRoute !== route)) {
            throw new ChannelError('invalid_access', '会话不属于此插件。')
          }
          return route
        }
        const liveInbox = Boolean(this.inboxSelection && this.targetedPushEnabled)
        const bound = liveInbox ? this.boundInboxPushAccess(binding, consumer) : undefined
        let route = conversationRoute()
        if (liveInbox) {
          if (!bound || (route && route !== bound.route)) {
            throw new ChannelError('permission_denied', '仅可向此账号当前已绑定且启用的收件箱推送。')
          }
          route = bound.route
          if (message.conversationId !== undefined && message.conversationId !== bound.conversationId) {
            throw new ChannelError('invalid_access', '该会话对应的收件箱授权已失效。')
          }
          if ((message.text !== undefined && !route.target.repliesWith.includes('text'))
            || (message.file !== undefined && !route.target.repliesWith.includes('file'))) {
            throw new ChannelError('permission_denied', '此收件箱不支持该消息类型。')
          }
        }
        const access = liveInbox ? bound?.token : this.pushAccess(binding, consumer, route)
        if (!access) throw new ChannelError('permission_denied', '此插件未获准主动推送微信消息。')
        const targetedUserId = targeted ? message.weixinUserId! : undefined
        const assertTargetedPushEnabled = () => {
          if (!liveInbox && targetedUserId !== undefined && this.targetedPushEnabled
            && !this.targetedPushEnabled(binding.epoch, targetedUserId)) {
            throw new ChannelError('permission_denied', '此微信用户的插件推送已关闭。')
          }
        }
        assertTargetedPushEnabled()
        const signal = AbortSignal.any([binding.signal, consumer.signal])
        return this.delivery.submit({
          ...this.deliveryInput(binding, consumer.id, message.idempotencyKey, message,
            () => {
              if (route) this.assertRegisteredRoute(route)
              const currentAccess = liveInbox ? this.boundInboxPushAccess(binding, consumer)?.token
                : this.pushAccess(binding, consumer, route)
              if (currentAccess !== access) {
                throw new ChannelError('permission_denied', '微信推送权限已变更。')
              }
              assertTargetedPushEnabled()
              if (message.conversationId !== undefined) conversationRoute()
            }),
          retryIfUnsent: message.retryIfUnsent,
          source: consumer.title,
          signal,
        })
      },
      getDelivery: id => {
        this.assertCurrent(consumer)
        const delivery = this.store.getOutboundRecord(id)
        if (delivery?.consumerId === consumerId && this.bindings().some(binding =>
          !binding.signal.aborted && binding.epoch === delivery.bindingEpoch && binding.auth.ownerId === delivery.peerId)) {
          return delivery.receipt
        }
      },
    }
  }

  accessViewForEpoch(bindingEpoch: string): ChannelAccessView {
    return {
      ready: true,
      smartRouting: false,
      settings: this.store.modeSettings(bindingEpoch),
      plugins: this.listPlugins(),
      requests: [],
    }
  }

  configureModeForEpoch(bindingEpoch: string, input: ChannelModeUpdate): void {
    const current = this.store.modeSettings(bindingEpoch)
    if (input.bindingId !== current.bindingId || input.expectedRevision !== current.revision) {
      throw new ChannelError('request_changed', '插件授权设置已变更，请刷新后再保存。')
    }
    if (input.inboundPlugins.some(id => !current.inboundPlugins.includes(id) && !this.agentTools.has(id))
      || input.pushPlugins.some(id => !current.pushPlugins.includes(id) && !this.consumers.has(id))) {
      throw new ChannelError('request_changed', '插件能力已变更，请刷新后再保存。')
    }
    if (!this.store.configureMode(bindingEpoch, { ...input, mode: 'normal' }, undefined)) {
      throw new ChannelError('request_changed', '插件授权设置已变更，请刷新后再保存。')
    }
  }

  accessView(smartRouting: boolean, consumerId?: string): ChannelAccessView {
    const binding = this.currentBinding()
    const requests = binding ? this.store.listAccessRequests({ consumerId, bindingEpoch: binding.epoch }) : []
    const exclusive = binding && this.store.exclusiveAccess(binding.epoch)
    const owner = exclusive && this.store.getConsumer(exclusive.request.consumerId)
    return {
      ready: Boolean(binding), smartRouting,
      ...(!consumerId && binding ? { settings: this.store.modeSettings(binding.epoch), plugins: [...this.consumers.values()].map(consumer => ({
        id: consumer.id, title: consumer.title, inbound: this.agentTools.has(consumer.id), push: true,
      })) } : {}),
      ...(binding && exclusive ? { exclusive: {
        consumer: owner?.title ?? '已授权插件', requestId: exclusive.request.requestId,
        ready: Boolean(this.exclusiveRoute(binding, exclusive)),
      } } : {}),
      requests: requests.flatMap(request => {
        const consumer = this.consumers.get(request.consumerId)
        const route = request.targetId ? this.targets.get(request.targetId) : undefined
        if (!consumer || (request.targetId && !route) || request.spec.version !== this.accessVersion(consumer, route)) return []
        return [{ id: request.requestId, consumer: consumer.title, source: consumer.source,
          target: route?.target.title, description: route?.target.description,
          status: request.status, permissions: request.spec.permissions }]
      }),
    }
  }

  configureMode(input: ChannelModeUpdate): void {
    const binding = this.requireBinding()
    const current = this.store.modeSettings(binding.epoch)
    if (input.bindingId !== current.bindingId || input.expectedRevision !== current.revision) {
      throw new ChannelError('request_changed', '通道设置已变更，请刷新后再保存。')
    }
    // A temporarily unloaded plugin may keep an existing grant but cannot receive a new one.
    if (input.inboundPlugins.some(id => !current.inboundPlugins.includes(id) && !this.agentTools.has(id))
      || input.pushPlugins.some(id => !current.pushPlugins.includes(id) && !this.consumers.has(id))) {
      throw new ChannelError('request_changed', '插件能力已变更，请刷新后再保存。')
    }
    let owner: ExclusiveAccess | undefined
    if (input.mode === 'exclusive') {
      const request = input.exclusiveRequestId && this.store.getAccessRequest(input.exclusiveRequestId)
      const route = request && request.targetId && this.targets.get(request.targetId)
      if (!request || request.spec.bindingEpoch !== binding.epoch || !route || route.registration.id !== request.consumerId
        || request.spec.version !== this.targetAccessVersion(route) || !request.spec.permissions.includes('inbound.auto')
        || !request.spec.permissions.includes('interaction.reply')) {
        throw new ChannelError('invalid_access', '请选择当前支持独占接收的插件。')
      }
      owner = { request, conversationId: digest(['exclusive', binding.epoch, request.targetId]), revision: randomUUID() }
    }
    if (!this.store.configureMode(binding.epoch, input, owner)) {
      throw new ChannelError('request_changed', '通道设置已变更，请刷新后再保存。')
    }
  }

  agentToolAllowed(epoch: string, consumerId: string): boolean {
    const binding = this.currentBinding()
    if (!binding || binding.epoch !== epoch || binding.signal.aborted || !this.consumers.has(consumerId)) return false
    const settings = this.store.modeSettings(epoch)
    return settings.mode === 'normal' && this.agentTools.has(consumerId)
  }

  private pushAccess(binding: ChannelBinding, consumer: Registration, route?: RegisteredTarget): string | undefined {
    this.assertCurrent(consumer)
    this.assertBinding(binding)
    const exclusive = this.store.exclusiveAccess(binding.epoch)
    if (exclusive) {
      return exclusive.request.consumerId === consumer.id && (!route || exclusive.request.targetId === route.target.targetId)
        && this.exclusiveRoute(binding, exclusive) ? exclusive.revision : undefined
    }
    const settings = this.store.modeSettings(binding.epoch)
    return !settings.pushRestricted || settings.pushPlugins.includes(consumer.id)
      ? digest([settings.bindingId, settings.revision, consumer.id]) : undefined
  }

  private boundInboxPushAccess(binding: ChannelBinding, consumer: Registration):
    { route: RegisteredTarget; token: string; conversationId: string } | undefined {
    this.assertCurrent(consumer)
    try { this.assertBinding(binding) } catch { return undefined }
    const selection = this.inboxSelection?.(binding.epoch)
    if (!selection?.inboxTargetId || !selection.inboxGrantId
      || !this.targetedPushEnabled?.(binding.epoch, binding.auth.ownerId)) return undefined
    const route = this.targets.get(selection.inboxTargetId)
    if (!route || route.handler || route.registration !== consumer || route.registration.signal.aborted) return undefined
    const conversationId = accountInboxConversationId(binding, route.target.targetId, selection.inboxGrantId)
    return { route, conversationId, token: digest([conversationId, this.targetAccessVersion(route)]) }
  }

  exclusiveRoute(binding: ChannelBinding, ownership: ExclusiveAccess): { route: RegisteredTarget; permission: ReceivePermission } | undefined {
    const request = ownership.request
    const route = request.targetId && this.targets.get(request.targetId)
    const permission = 'inbound.auto'
    if (request.status !== 'approved' || !route || route.registration.id !== request.consumerId
      || this.targetAccessVersion(route) !== request.spec.version || !this.targetAllowed(route, binding, permission)
      || !this.targetAllowed(route, binding, 'interaction.reply')) return undefined
    return { route, permission }
  }

  decideAccess(id: string, status: 'approved' | 'denied' | 'revoked', expectedExclusiveRequestId?: string | null): void {
    const binding = this.requireBinding()
    const exclusive = this.store.exclusiveAccess(binding.epoch)
    const request = this.store.listAccessRequests({ bindingEpoch: binding.epoch }).find(entry => entry.requestId === id)
    const consumer = request && this.consumers.get(request.consumerId)
    const route = request?.targetId ? this.targets.get(request.targetId) : undefined
    const revokeOwner = status === 'revoked' && exclusive?.request.requestId === id
    if (!request || (!revokeOwner && (!consumer || (request.targetId && !route) || request.spec.version !== this.accessVersion(consumer, route)))
      || (status === 'revoked' && request.status !== 'approved')
      || (status === 'denied' && request.status !== 'pending') || (status === 'approved' && request.status === 'approved')) {
      throw new ChannelError('request_changed', '这项申请已变更，请刷新后再处理。')
    }
    if (status === 'approved' && expectedExclusiveRequestId !== undefined && (!route
      || !request.spec.permissions.includes('interaction.reply')
      || !request.spec.permissions.includes('inbound.auto'))) {
      throw new ChannelError('invalid_access', '独占接收需要同时申请接收和回复消息。')
    }
    const change = this.store.decideAccessRequest({ requestId: id, status,
      ...(expectedExclusiveRequestId !== undefined ? { exclusive: {
        expectedRequestId: expectedExclusiveRequestId,
        conversationId: digest(['exclusive', binding.epoch, request.targetId]),
        revision: randomUUID(),
      } } : {}),
    })
    if (!change) throw new ChannelError('request_changed', '当前接收插件已变更，请刷新后再处理。')
    if (status === 'revoked' && route) {
      for (const permission of ['inbound.explicit', 'inbound.auto'] as const) {
        if (!this.targetAllowed(route, binding, permission)) {
          this.store.revokeInboxPermission(binding.epoch, route.target.targetId, permission)
        }
      }
      for (const wait of this.store.listOpenWaits(binding.epoch, binding.auth.ownerId)) {
        const scope = wait.prompt.routing
        if (wait.targetId === route.target.targetId && scope
          && (!this.targetAllowed(route, binding, scope.permission) || !this.targetAllowed(route, binding, 'interaction.reply'))) {
          this.store.finishReplyWait(wait.waitId, 'cancelled')
        }
      }
    }
  }

  targetAllowed(route: RegisteredTarget, binding: ChannelBinding, permission: ChannelPermission): boolean {
    try {
      this.assertGrants(route.registration, binding, [permission], route)
      return true
    } catch {
      return false
    }
  }

  authorizedCapabilities(binding: ChannelBinding): AuthorizedCapability[] {
    return [...this.targets.values()].flatMap(route => {
      if (!this.targetAllowed(route, binding, 'inbound.auto') && !this.targetAllowed(route, binding, 'inbound.explicit')) return []
      return [{ plugin: route.registration.title, capability: route.target.title, description: route.target.description }]
    })
  }

  listInboxTargets(): Array<{ id: string; plugin: string; title: string }> {
    return [...this.targets.values()].filter(route => !route.handler && !route.registration.signal.aborted)
      .map(route => ({ id: route.target.targetId, plugin: route.registration.title, title: route.target.title }))
  }

  bindings(): ChannelBinding[] {
    const primary = this.currentBinding()
    return this.allBindings?.() ?? (primary ? [primary] : [])
  }

  inboxAccessVersion(route: RegisteredTarget, binding: ChannelBinding): string {
    const version = this.targetAccessVersion(route)
    const selection = this.inboxSelection?.(binding.epoch)
    return selection ? digest([version, selection.inboxGrantId]) : version
  }

  targetAccessVersion(route: RegisteredTarget): string {
    return this.accessVersion(route.registration, route)
  }

  savedTargetAllowed(saved: { target: RouteTarget; accessVersion: string }, binding: ChannelBinding, permission: ChannelPermission): boolean {
    try { this.assertBinding(binding) } catch { return false }
    if (saved.target.ref.kind !== 'plugin-capability') return false
    const exclusive = this.store.exclusiveAccess(binding.epoch)
    if (exclusive && exclusive.request.targetId !== saved.target.targetId) return false
    return this.store.listAccessRequests({ consumerId: saved.target.ref.consumerId, bindingEpoch: binding.epoch, status: 'approved' })
      .some(request => request.targetId === saved.target.targetId && request.spec.version === saved.accessVersion
        && request.spec.permissions.includes(permission))
  }

  reply(route: RegisteredTarget, binding: ChannelBinding, permission: ChannelPermission,
    contextToken: string | undefined, key: string, content: DeliveryContent, validateClaim?: () => void, requestId?: string): DeliveryReceipt {
    if ((content.text && !route.target.repliesWith.includes('text')) || (content.file && !route.target.repliesWith.includes('file'))) {
      throw new ChannelError('permission_denied', '该能力未获准回传这种消息。')
    }
    return this.delivery.submit({
      ...this.deliveryInput(binding, `reply:${route.registration.id}`, key, content, () => {
        validateClaim?.()
        this.assertGrants(route.registration, binding, [permission, 'interaction.reply'], route)
      }),
      source: route.registration.title, requestId,
      signal: AbortSignal.any([binding.signal, route.registration.signal]),
      destination: contextToken === undefined ? binding.destination : async () => ({ to: binding.auth.ownerId, contextToken }),
    })
  }

  notify(binding: ChannelBinding, contextToken: string, key: string, text: string, requestId?: string): void {
    const revision = this.store.modeSettings(binding.epoch).revision
    this.delivery.submit({
      ...this.deliveryInput(binding, 'dsh-weixin/inbound', key, { text }, () => {
        this.assertBinding(binding)
        if (this.store.modeSettings(binding.epoch).revision !== revision) {
          throw new ChannelError('permission_denied', '微信通道设置已变更。')
        }
      }),
      source: '微信通道', requestId,
      destination: async () => ({ to: binding.auth.ownerId, contextToken }),
    })
  }

  requireBinding(): ChannelBinding {
    const binding = this.currentBinding()
    if (!binding) throw new ChannelError('owner_unbound', '请先扫码连接微信。')
    this.assertBinding(binding)
    return binding
  }

  assertRegisteredRoute(route: RegisteredTarget): void {
    this.assertCurrent(route.registration)
    if (this.targets.get(route.target.targetId) !== route) throw new ChannelError('consumer_unavailable', '此能力已卸载。')
  }

  private deliveryInput(binding: ChannelBinding, consumerId: string, key: string,
    content: DeliveryContent, authorize: () => void) {
    return { auth: binding.auth, bindingEpoch: binding.epoch, peerId: binding.auth.ownerId, consumerId, key,
      content, authorize, signal: binding.signal, destination: binding.destination }
  }

  private registerTarget(consumer: Registration, spec: CapabilityRegistration, handler?: InboundHandler): RegisteredTarget {
    this.assertCurrent(consumer)
    if (typeof spec.capabilityId !== 'string' || !CAPABILITY_ID.test(spec.capabilityId)) {
      throw new ChannelError('invalid_registration', '能力标识无效。')
    }
    const targetId = digest([consumer.id, spec.capabilityId])
    const alias = spec.alias
    if (this.targets.has(targetId) || (alias !== undefined && (typeof alias !== 'string' || !CAPABILITY_ID.test(alias) || RESERVED_ALIASES.has(alias)
      || [...this.targets.values()].some(route => route.alias === alias)))) {
      throw new ChannelError('route_conflict', '能力标识或别名已占用。')
    }
    const examples = spec.examples ?? []
    const repliesWith = [...new Set<ContentKind>(spec.repliesWith ?? ['text'])]
    if (examples.length > 8 || repliesWith.some(kind => kind !== 'text' && kind !== 'file')) {
      throw new ChannelError('invalid_registration', '能力的示例或回传类型无效。')
    }
    const target: RouteTarget = {
      targetId, title: bounded(spec.title, 80, '能力名称'), description: bounded(spec.description, 300, '能力说明'),
      examples: examples.map(example => bounded(example, 160, '能力示例')), accepts: ['text'], repliesWith,
      ref: { kind: 'plugin-capability', consumerId: consumer.id, capabilityId: spec.capabilityId },
    }
    this.store.putTarget(target, consumer.id)
    const route = { target, handler, registration: consumer, alias }
    this.store.saveInboxCapability(targetId, handler ? undefined : this.targetAccessVersion(route))
    this.targets.set(targetId, route)
    return route
  }

  private requestAccess(consumer: Registration, access: ChannelAccessRequest): { requestId: string } {
    this.assertCurrent(consumer)
    const binding = this.requireBinding()
    const route = access.targetId ? this.targets.get(access.targetId) : undefined
    const applicable = route ? new Set([...TARGET_PERMISSIONS, ...SEND_PERMISSIONS]) : SEND_PERMISSIONS
    const permissions = [...new Set(access.permissions)].sort()
    if ((access.targetId && route?.registration !== consumer)
      || permissions.length === 0 || permissions.some(permission => !applicable.has(permission))) {
      throw new ChannelError('invalid_access', '申请的权限或目标无效。')
    }
    return this.store.createAccessRequest({ requestId: randomUUID(), consumerId: consumer.id, targetId: access.targetId,
      spec: { permissions, version: this.accessVersion(consumer, route), bindingEpoch: binding.epoch } })
  }

  private accessVersion(consumer: Registration, route?: RegisteredTarget): string {
    return digest([consumer.version, route?.target, route?.alias])
  }

  private assertGrants(consumer: Registration, binding: ChannelBinding,
    permissions: ChannelPermission[], route?: RegisteredTarget): void {
    this.assertCurrent(consumer)
    this.assertBinding(binding)
    const selection = this.inboxSelection?.(binding.epoch)
    if (selection && permissions.every(permission => TARGET_PERMISSIONS.has(permission))) {
      if (selection.inboxGrantId && route && !route.handler && selection.inboxTargetId === route.target.targetId
        && this.targets.get(route.target.targetId) === route) return
      throw new ChannelError('permission_denied', '当前收件箱配置不允许执行操作。')
    }
    const exclusive = this.store.exclusiveAccess(binding.epoch)
    if (exclusive) {
      const request = exclusive.request
      if (request.consumerId === consumer.id && request.targetId === route?.target.targetId && request.status === 'approved'
        && request.spec.version === this.accessVersion(consumer, route)
        && permissions.every(permission => request.spec.permissions.includes(permission))) return
      throw new ChannelError('permission_denied', '当前独占授权不允许执行操作。')
    }
    const version = this.accessVersion(consumer, route)
    const targetId = route?.target.targetId
    const requests = this.store.listAccessRequests({ consumerId: consumer.id, bindingEpoch: binding.epoch, status: 'approved' })
    for (const permission of permissions) {
      if (!requests.some(request => request.targetId === targetId && request.spec.version === version
        && request.spec.permissions.includes(permission))) {
        throw new ChannelError('permission_denied', '此插件或能力尚未获得对应的微信通道授权。')
      }
    }
  }

  private assertCurrent(consumer: Registration): void {
    if (this.closing || consumer.signal.aborted || this.consumers.get(consumer.id) !== consumer) {
      throw new ChannelError('consumer_unavailable', '调用方已卸载或重新加载。')
    }
  }

  private assertBinding(binding: ChannelBinding): void {
    const current = this.bindings().find(item => item.epoch === binding.epoch)
    if (binding.signal.aborted || current?.epoch !== binding.epoch || current.auth.ownerId !== binding.auth.ownerId) {
      throw new ChannelError('binding_changed', '微信绑定已变更。')
    }
  }
}
