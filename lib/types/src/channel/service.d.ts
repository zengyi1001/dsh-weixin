import { Service, type Context } from '@deepseek-ai/cordis';
import type { Auth } from '../ilink.js';
import type { AttachmentTarget } from '../media.js';
import type { ChannelPermission, ContentKind, ConversationInbox, DeliveryReceipt, DispatchRequest, InteractionContext, RouteTarget } from './contract.js';
import { DeliveryQueue, type DeliveryContent } from './delivery.js';
import { SqliteChannelStore } from './store.js';
import type { ChannelAccessView } from './access-view.js';
import { InboxRuntime } from './inbox.js';
export interface ChannelBinding {
    auth: Auth & {
        ownerId: string;
    };
    epoch: string;
    signal: AbortSignal;
    destination(): Promise<AttachmentTarget | undefined>;
}
export interface ConsumerRegistration {
    title: string;
    version: string;
    description?: string;
}
export interface AuthorizedCapability {
    plugin: string;
    capability: string;
    description: string;
}
export interface CapabilityRegistration {
    capabilityId: string;
    title: string;
    description: string;
    examples?: string[];
    alias?: string;
    repliesWith?: ContentKind[];
}
export interface ChannelAccessRequest {
    targetId?: string;
    permissions: ChannelPermission[];
}
type InboundHandler = (request: DispatchRequest, context: InteractionContext) => Promise<void> | void;
export interface ConsumerHandle {
    consumerId: string;
    registerTarget(spec: CapabilityRegistration, handler: InboundHandler): RouteTarget;
    registerCapability(spec: CapabilityRegistration): {
        targetId: string;
        inbox: ConversationInbox;
    };
    requestAccess(spec: ChannelAccessRequest): {
        requestId: string;
    };
    getAccess(): ChannelAccessView['requests'];
    sendToOwner(message: DeliveryContent & {
        idempotencyKey: string;
        retryIfUnsent?: boolean;
        targetId?: string;
    }): DeliveryReceipt;
    getDelivery(deliveryId: string): DeliveryReceipt | undefined;
}
export interface WeixinChannel {
    readonly apiVersion: 1;
    registerConsumer(spec: ConsumerRegistration): ConsumerHandle;
}
declare module '@deepseek-ai/cordis' {
    interface Context {
        weixinChannel: WeixinChannel;
    }
    interface Events {
        /** Whether an authorized business integration forwards native Schedule results for this binding. @mode bail */
        'weixin/schedule-result-forwarding'(): true | undefined;
    }
}
export interface RegisteredTarget {
    target: RouteTarget;
    registration: Registration;
    handler?: InboundHandler;
    alias?: string;
}
interface Registration {
    id: string;
    source: string;
    title: string;
    version: string;
    signal: AbortSignal;
}
export declare class WeixinChannelService extends Service implements WeixinChannel {
    private readonly runtime;
    readonly apiVersion: 1;
    constructor(ctx: Context, runtime: ChannelRuntime);
    registerConsumer(spec: ConsumerRegistration): ConsumerHandle;
}
export declare class ChannelRuntime {
    readonly store: SqliteChannelStore;
    readonly currentBinding: () => ChannelBinding | undefined;
    readonly targets: Map<string, RegisteredTarget>;
    readonly delivery: DeliveryQueue;
    readonly inbox: InboxRuntime;
    private readonly consumers;
    private closing;
    static open(profileDir: string, binding: () => ChannelBinding | undefined): Promise<ChannelRuntime>;
    constructor(store: SqliteChannelStore, currentBinding: () => ChannelBinding | undefined);
    close(): Promise<void>;
    register(ctx: Context, spec: ConsumerRegistration): ConsumerHandle;
    accessView(smartRouting: boolean, consumerId?: string): ChannelAccessView;
    decideAccess(id: string, status: 'approved' | 'denied' | 'revoked'): void;
    webPush(content: DeliveryContent, key: string, signal: AbortSignal): Promise<DeliveryReceipt | undefined>;
    targetAllowed(route: RegisteredTarget, binding: ChannelBinding, permission: ChannelPermission): boolean;
    authorizedCapabilities(binding: ChannelBinding): AuthorizedCapability[];
    targetAccessVersion(route: RegisteredTarget): string;
    savedTargetAllowed(saved: {
        target: RouteTarget;
        accessVersion: string;
    }, binding: ChannelBinding, permission: ChannelPermission): boolean;
    reply(route: RegisteredTarget, binding: ChannelBinding, permission: ChannelPermission, contextToken: string | undefined, key: string, content: DeliveryContent, validateClaim?: () => void, requestId?: string): DeliveryReceipt;
    notify(binding: ChannelBinding, contextToken: string, key: string, text: string, requestId?: string): void;
    requireBinding(): ChannelBinding;
    assertRegisteredRoute(route: RegisteredTarget): void;
    private deliveryInput;
    private registerTarget;
    private requestAccess;
    private accessVersion;
    private assertGrants;
    private assertCurrent;
    private assertBinding;
}
export {};
