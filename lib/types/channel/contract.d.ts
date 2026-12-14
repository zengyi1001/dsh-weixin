/** Stable, public types shared by channel routers, targets and delivery code. */
import type { ChannelPermission } from './access-view.js';
export type { ChannelPermission } from './access-view.js';
export type ContentKind = 'text' | 'file';
export type TargetRef = {
    kind: 'dsh-session';
    sessionId: string;
} | {
    kind: 'plugin-capability';
    consumerId: string;
    capabilityId: string;
} | {
    kind: 'clawbot';
    roleId: string;
};
export interface RouteTarget {
    targetId: string;
    title: string;
    description: string;
    examples: string[];
    projectLabel?: string;
    accepts: ContentKind[];
    repliesWith: ContentKind[];
    ref: TargetRef;
}
export type RouteDecision = {
    kind: 'invoke';
    targetId: string;
} | {
    kind: 'continue';
    interactionId: string;
    waitId?: string;
} | {
    kind: 'clarify';
    candidateIds: string[];
} | {
    kind: 'clarifyNewRequest';
    candidateIds: string[];
} | {
    kind: 'confirm';
    optionId: string;
} | {
    kind: 'repeatClarification';
} | {
    kind: 'catalog';
} | {
    kind: 'unmatchedBusiness';
} | {
    kind: 'default';
};
export interface AttachmentRef {
    attachmentId: string;
    name: string;
    mimeType: string;
    size: number;
}
export interface DispatchRequest {
    requestId: string;
    interactionId: string;
    targetId: string;
    kind: 'invocation' | 'followup';
    text: string;
    attachments: AttachmentRef[];
    stateRef?: string;
    /** Server-selected wait consumed atomically when this inbox request was accepted. */
    waitId?: string;
}
export interface InteractionReply {
    text?: string;
    attachments?: AttachmentRef[];
    /** A single ephemeral file payload; the store only records its delivery receipt. */
    file?: {
        name: string;
        bytes: Uint8Array;
    };
}
export interface ConversationInbox {
    onAvailable(listener: () => void): () => void;
    claimNext(): Promise<InboxClaim | undefined>;
    ack(claimToken: string): Promise<void>;
    release(claimToken: string): Promise<void>;
}
export interface InboxClaim {
    claimToken: string;
    conversationId: string;
    requestId: string;
    /** Trusted Weixin owner id resolved from the stored inbox record and live binding. */
    weixinUserId: string;
    text: string;
    stateRef?: string;
    /** Present only on a response accepted against this exact pending prompt. */
    waitId?: string;
    /** Revalidate the active lease and channel grants immediately before a business write. */
    assertCurrent(): void;
    reply(message: InteractionReply & {
        idempotencyKey: string;
    }): Promise<DeliveryReceipt>;
    requestReply(prompt: ReplyPrompt): Promise<ReplyWaitReceipt>;
}
export type DeliveryStatus = 'queued' | 'in_flight' | 'accepted' | 'blocked' | 'partial' | 'unknown';
export interface DeliveryReceipt {
    deliveryId: string;
    status: DeliveryStatus;
    partCount: number;
    acceptedParts: number;
}
export interface ReplyPrompt {
    waitId?: string;
    taskLabel: string;
    text: string;
    expectedAnswers?: string[];
    stateRef?: string;
    expiresAt: number;
    routing?: {
        accessVersion: string;
        permission: Extract<ChannelPermission, 'inbound.explicit' | 'inbound.auto'>;
    };
}
export interface ReplyWaitReceipt {
    waitId: string;
    status: 'waiting' | 'answered' | 'expired' | 'cancelled';
}
export interface InteractionContext {
    signal: AbortSignal;
    reply(message: InteractionReply): Promise<DeliveryReceipt>;
    requestReply(prompt: ReplyPrompt): Promise<ReplyWaitReceipt>;
}
export interface ConsumerSpec {
    consumerId: string;
    title: string;
    description?: string;
    version: string;
}
export interface AccessSpec {
    permissions: ChannelPermission[];
    targetId?: string;
    /** Binding epoch captured when requested; a grant cannot migrate on rebind. */
    bindingEpoch: string;
    version: string;
}
