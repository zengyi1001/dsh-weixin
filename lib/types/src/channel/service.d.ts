import { Service, type Context } from '@deepseek-ai/cordis';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { Auth } from '../ilink.js';
import type { AttachmentTarget } from '../media.js';
import type { ChannelPermission, ContentKind, ConversationInbox, DeliveryReceipt, DispatchRequest, InteractionContext, RouteTarget } from './contract.js';
import { DeliveryQueue, type DeliveryContent } from './delivery.js';
import { SqliteChannelStore, type ExclusiveAccess, type ReceivePermission } from './store.js';
import type { ChannelAccessView, ChannelModeUpdate } from './access-view.js';
import { ChannelAgentTools } from './agent-tools.js';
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
    registerAgentTools(definitions: readonly ToolDefinition[]): () => void;
    getAgentToolAccess(): string | undefined;
    getPushAccess(weixinUserId?: string): string | undefined;
    sendToOwner(message: DeliveryContent & {
        idempotencyKey: string;
        retryIfUnsent?: boolean;
        targetId?: string;
        weixinUserId?: string;
        conversationId?: string;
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
export declare function accountInboxConversationId(binding: ChannelBinding, targetId: string, grantId: string): string;
export declare class WeixinChannelService extends Service implements WeixinChannel {
    private readonly runtime;
    readonly apiVersion: 1;
    constructor(ctx: Context, runtime: ChannelRuntime);
    registerConsumer(spec: ConsumerRegistration): ConsumerHandle;
}
export declare class ChannelRuntime {
    readonly store: SqliteChannelStore;
    readonly currentBinding: () => ChannelBinding | undefined;
    inboxSelection?: (epoch: string) => {
        inboxTargetId?: string;
        inboxGrantId?: string;
    } | undefined;
    allBindings?: () => ChannelBinding[];
    private targetedPushEnabled?;
    private allowImplicitPushRecipient?;
    readonly targets: Map<string, RegisteredTarget>;
    readonly delivery: DeliveryQueue;
    readonly inbox: InboxRuntime;
    readonly agentTools: ChannelAgentTools;
    private readonly consumers;
    private closing;
    setTargetedPushEnabled(handler: (bindingEpoch: string, weixinUserId: string) => boolean, allowImplicitRecipient?: () => boolean): void;
    listPlugins(): Array<{
        id: string;
        title: string;
        inbound: boolean;
        push: boolean;
    }>;
    static open(profileDir: string, binding: () => ChannelBinding | undefined): Promise<ChannelRuntime>;
    constructor(store: SqliteChannelStore, currentBinding: () => ChannelBinding | undefined);
    close(): Promise<void>;
    register(ctx: Context, spec: ConsumerRegistration): ConsumerHandle;
    accessViewForEpoch(bindingEpoch: string): ChannelAccessView;
    configureModeForEpoch(bindingEpoch: string, input: ChannelModeUpdate): void;
    accessView(smartRouting: boolean, consumerId?: string): ChannelAccessView;
    configureMode(input: ChannelModeUpdate): void;
    agentToolAllowed(epoch: string, consumerId: string): boolean;
    private pushAccess;
    private boundInboxPushAccess;
    exclusiveRoute(binding: ChannelBinding, ownership: ExclusiveAccess): {
        route: RegisteredTarget;
        permission: ReceivePermission;
    } | undefined;
    decideAccess(id: string, status: 'approved' | 'denied' | 'revoked', expectedExclusiveRequestId?: string | null): void;
    targetAllowed(route: RegisteredTarget, binding: ChannelBinding, permission: ChannelPermission): boolean;
    authorizedCapabilities(binding: ChannelBinding): AuthorizedCapability[];
    listInboxTargets(): Array<{
        id: string;
        plugin: string;
        title: string;
    }>;
    bindings(): ChannelBinding[];
    inboxAccessVersion(route: RegisteredTarget, binding: ChannelBinding): string;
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
