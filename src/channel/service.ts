import { Service, type Context } from '@deepseek-ai/cordis'
import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { Auth } from '../ilink.js'
import type { AttachmentTarget } from '../media.js'
import type {
  ChannelPermission, ContentKind, ConversationInbox, DeliveryReceipt, DispatchRequest, InteractionContext, RouteTarget,
} from './contract.js'
import { ChannelError, DeliveryQueue, type DeliveryContent } from './delivery.js'
import { SqliteChannelStore } from './store.js'
import type { ChannelAccessView } from './access-view.js'
import { InboxRuntime } from './inbox.js'

const WEB_SENDER = 'dsh-weixin/web'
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
  sendToOwner(message: DeliveryContent & { idempotencyKey: string; retryIfUnsent?: boolean; targetId?: string }): DeliveryReceipt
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
  readonly targets = new Map<string, RegisteredTarget>()
  readonly delivery: DeliveryQueue
  readonly inbox: InboxRuntime
  private readonly consumers = new Map<string, Registration>()
  private closing = false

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
      sendToOwner: message => {
        const binding = this.requireBinding()
        const route = message.targetId ? this.targets.get(message.targetId) : undefined
        if (message.targetId && route?.registration !== consumer) {
          throw new ChannelError('invalid_access', '发送目标无效。')
        }
        const permissions: ChannelPermission[] = []
        if (message.text?.trim()) permissions.push('send.text')
        if (message.file) permissions.push('send.file')
        return this.delivery.submit({
          ...this.deliveryInput(binding, consumer.id, message.idempotencyKey, message,
            () => {
              if (route) this.assertRegisteredRoute(route)
              this.assertGrants(consumer, binding, permissions, route)
            }),
          retryIfUnsent: message.retryIfUnsent,
          source: consumer.title,
          signal: AbortSignal.any([binding.signal, consumer.signal]),
        })
      },
      getDelivery: id => {
        this.assertCurrent(consumer)
        const binding = this.requireBinding()
        const delivery = this.store.getOutboundRecord(id)
        return delivery?.bindingEpoch === binding.epoch && delivery.consumerId === consumerId ? delivery.receipt : undefined
      },
    }
  }

  accessView(smartRouting: boolean, consumerId?: string): ChannelAccessView {
    const binding = this.currentBinding()
    const requests = binding ? this.store.listAccessRequests({ consumerId, bindingEpoch: binding.epoch }) : []
    return {
      ready: Boolean(binding), smartRouting,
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

  decideAccess(id: string, status: 'approved' | 'denied' | 'revoked'): void {
    const binding = this.requireBinding()
    const request = this.store.listAccessRequests({ bindingEpoch: binding.epoch }).find(entry => entry.requestId === id)
    const consumer = request && this.consumers.get(request.consumerId)
    const route = request?.targetId ? this.targets.get(request.targetId) : undefined
    if (!request || !consumer || (request.targetId && !route) || request.spec.version !== this.accessVersion(consumer, route)
      || (status === 'revoked' && request.status !== 'approved')
      || (status === 'denied' && request.status !== 'pending') || (status === 'approved' && request.status === 'approved')) {
      throw new ChannelError('request_changed', '这项申请已变更，请刷新后再处理。')
    }
    this.store.decideAccessRequest({ requestId: id, status })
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

  async webPush(content: DeliveryContent, key: string, signal: AbortSignal): Promise<DeliveryReceipt | undefined> {
    const binding = this.requireBinding()
    const receipt = this.delivery.submit({
      ...this.deliveryInput(binding, WEB_SENDER, key, content, () => this.assertBinding(binding)),
      source: 'DSH Web 推送',
      signal: AbortSignal.any([binding.signal, signal]),
    })
    return this.delivery.completed(receipt.deliveryId)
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

  targetAccessVersion(route: RegisteredTarget): string {
    return this.accessVersion(route.registration, route)
  }

  savedTargetAllowed(saved: { target: RouteTarget; accessVersion: string }, binding: ChannelBinding, permission: ChannelPermission): boolean {
    try { this.assertBinding(binding) } catch { return false }
    if (saved.target.ref.kind !== 'plugin-capability') return false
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
    this.delivery.submit({
      ...this.deliveryInput(binding, 'dsh-weixin/inbound', key, { text }, () => this.assertBinding(binding)),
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
    const current = this.currentBinding()
    if (binding.signal.aborted || current?.epoch !== binding.epoch || current.auth.ownerId !== binding.auth.ownerId) {
      throw new ChannelError('binding_changed', '微信绑定已变更。')
    }
  }
}
