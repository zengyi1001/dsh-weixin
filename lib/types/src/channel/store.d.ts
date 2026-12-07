import type { AccessSpec, ChannelPermission, DeliveryReceipt, DeliveryStatus, ReplyWaitReceipt, RouteTarget } from './contract.js';
import type { ConsumerSpec } from './contract.js';
export type AccessRequestStatus = 'pending' | 'approved' | 'denied' | 'revoked';
export type ReplyWaitStatus = ReplyWaitReceipt['status'];
export type ReceivePermission = Extract<ChannelPermission, 'inbound.explicit' | 'inbound.auto'>;
export interface AccessRequestInput {
    requestId: string;
    consumerId: string;
    targetId?: string;
    spec: AccessSpec;
    createdAt?: number;
}
export interface AccessRequestRecord extends AccessRequestInput {
    status: AccessRequestStatus;
    decidedAt?: number;
}
export interface AccessRequestQuery {
    consumerId?: string;
    bindingEpoch?: string;
    status?: AccessRequestStatus;
}
export interface GrantInput {
    consumerId: string;
    targetId?: string;
    bindingEpoch: string;
    permission: ChannelPermission;
    grantedAt?: number;
}
export interface InboundClaim {
    bindingEpoch: string;
    peerId: string;
    messageId: string;
    requestId: string;
    waitId?: string;
}
/** Durable inbound work. `interactionId` is the conversation alias used for FIFO ordering. */
export interface InboxRecord {
    inboxId: string;
    bindingEpoch: string;
    peerId: string;
    targetId: string;
    interactionId: string;
    accessVersion?: string;
    receivePermission?: ReceivePermission;
    messageId: string;
    requestId: string;
    payload: unknown;
    attempts: number;
    availableAt: number;
    leaseOwner?: string;
    leaseUntil?: number;
}
export interface OutboundInput {
    deliveryId: string;
    bindingEpoch: string;
    consumerId: string;
    peerId: string;
    idempotencyKey: string;
    contentHash: string;
    partCount: number;
    createdAt?: number;
}
export interface OutboundRecord extends OutboundInput {
    receipt: DeliveryReceipt;
}
export interface OutboundQuery {
    bindingEpoch?: string;
    consumerId?: string;
}
export type CreateOutboundResult = {
    kind: 'created' | 'existing' | 'conflict';
    receipt: DeliveryReceipt;
};
export interface ReplyWaitInput {
    waitId: string;
    interactionId: string;
    bindingEpoch: string;
    peerId: string;
    targetId: string;
    prompt: import('./contract.js').ReplyPrompt & {
        routing?: {
            accessVersion: string;
            permission: 'inbound.explicit' | 'inbound.auto';
        };
    };
    expiresAt: number;
    createdAt?: number;
}
export interface ReplyWaitRecord extends ReplyWaitInput {
    status: ReplyWaitStatus;
    answeredAt?: number;
}
/**
 * Durable channel metadata store. The SQLite module is loaded only by `open`,
 * so importing the channel contract remains safe on older Node 22 runtimes.
 */
export declare class SqliteChannelStore {
    private readonly db;
    private constructor();
    static open(path: string): Promise<SqliteChannelStore>;
    close(): void;
    private migrate;
    private transaction;
    putConsumer(spec: ConsumerSpec): void;
    getConsumer(consumerId: string): ConsumerSpec | undefined;
    putTarget(target: RouteTarget, consumerId?: string): void;
    getTarget(targetId: string): RouteTarget | undefined;
    listTargets(): RouteTarget[];
    removeTarget(targetId: string): void;
    saveInboxCapability(targetId: string, accessVersion?: string): void;
    getInboxCapability(targetId: string): {
        target: RouteTarget;
        accessVersion: string;
    } | undefined;
    createAccessRequest(input: AccessRequestInput): AccessRequestRecord;
    private getAccessRequest;
    decideAccessRequest(input: {
        requestId: string;
        status: Exclude<AccessRequestStatus, 'pending'>;
        decidedAt?: number;
    }): AccessRequestRecord | undefined;
    revokeRequest(requestId: string, revokedAt?: number): boolean;
    listAccessRequests(query?: AccessRequestQuery): AccessRequestRecord[];
    grant(input: GrantInput): void;
    revokeGrant(input: Omit<GrantInput, 'grantedAt'>): void;
    hasGrant(input: Omit<GrantInput, 'grantedAt'>): boolean;
    getAccess(query: {
        consumerId: string;
        bindingEpoch: string;
        targetId?: string;
    }): GrantInput[];
    claimInbound(input: InboundClaim): boolean;
    hasInbound(input: {
        bindingEpoch: string;
        peerId: string;
        messageId: string;
    }): boolean;
    /** Store receipt, consume an optional reply wait, and enqueue work in one transaction. */
    enqueueInbound(input: InboundClaim & {
        targetId: string;
        interactionId: string;
        destinationRef?: string;
        title?: string;
        accessVersion?: string;
        receivePermission?: ReceivePermission;
        payload: unknown;
        receivedAt?: number;
    }): {
        accepted: boolean;
        duplicate: boolean;
    };
    /** Claim only the oldest unfinished item for this authenticated conversation. */
    claimInbox(input: {
        bindingEpoch: string;
        peerId: string;
        targetId: string;
        interactionId?: string;
        workerId: string;
        leaseMs: number;
        accessVersion?: string;
        permissions?: readonly ReceivePermission[];
        at?: number;
    }): InboxRecord | undefined;
    ackInbox(input: {
        inboxId: string;
        workerId: string;
        at?: number;
    }): boolean;
    releaseInbox(input: {
        inboxId: string;
        workerId: string;
        retryAt?: number;
        backoffMs?: number;
        at?: number;
    }): boolean;
    getInboxClaim(input: {
        inboxId: string;
        workerId: string;
        at?: number;
    }): InboxRecord | undefined;
    renewInboxLease(input: {
        inboxId: string;
        workerId: string;
        leaseMs: number;
    }): boolean;
    revokeInboxPermission(bindingEpoch: string, targetId: string, permission: ReceivePermission): void;
    /** Eligible conversation heads, including leases that expired and need a wake-up. */
    listPendingInboxConversations(at?: number): Array<{
        bindingEpoch: string;
        peerId: string;
        targetId: string;
        interactionId: string;
        accessVersion?: string;
        receivePermission?: ReceivePermission;
    }>;
    private expireInbox;
    private inboxRecord;
    createOutbound(input: OutboundInput): CreateOutboundResult;
    retryUnsentOutbound(deliveryId: string): boolean;
    private receipt;
    updateOutboundPart(deliveryId: string, partIndex: number, status: Extract<DeliveryStatus, 'in_flight' | 'accepted' | 'blocked' | 'unknown'>): DeliveryReceipt | undefined;
    setOutboundStatus(deliveryId: string, status: DeliveryStatus): DeliveryReceipt | undefined;
    getOutbound(deliveryId: string): DeliveryReceipt | undefined;
    getOutboundRecord(deliveryId: string): OutboundRecord | undefined;
    listOutbound(query?: OutboundQuery): OutboundRecord[];
    /** Mark work interrupted by a process restart without replaying bytes we did not persist. */
    recoverOutboundAfterRestart(): void;
    private outboundRecord;
    createInteraction(input: {
        interactionId: string;
        bindingEpoch: string;
        peerId: string;
        targetId: string;
        destinationRef: string;
        stateRef?: string;
        title?: string;
        createdAt?: number;
    }): void;
    getInteraction(interactionId: string): Record<string, unknown> | undefined;
    updateInteractionContext(interactionId: string, title: string, stateRef?: string): void;
    listActiveInteractions(bindingEpoch: string, peerId: string, limit?: number): Array<{
        interactionId: string;
        targetId: string;
        title?: string;
        stateRef?: string;
    }>;
    createReplyWait(input: ReplyWaitInput): ReplyWaitReceipt;
    commitInboxPrompt(input: ReplyWaitInput, queue: () => DeliveryReceipt): DeliveryReceipt;
    getReplyWait(waitId: string): ReplyWaitRecord | undefined;
    listOpenWaits(bindingEpoch: string, peerId: string): ReplyWaitRecord[];
    claimReplyWait(waitId: string, bindingEpoch: string, peerId: string, answeredAt?: number): boolean;
    finishReplyWait(waitId: string, status: 'expired' | 'cancelled', at?: number): boolean;
    private waitRecord;
}
