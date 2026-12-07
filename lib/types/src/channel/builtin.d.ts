import type { UserMessage } from '@deepseek-ai/dsh-session';
import type { SqliteChannelStore } from './store.js';
/** Separate namespace from capability targets and external channel consumers. */
export declare const BUILTIN_CLAWBOT_TARGET_ID: "dsh-weixin:clawbot";
type ClawbotContent = UserMessage['content'];
export interface BuiltinInboundMessage {
    peerId: string;
    messageId: string;
    /** Stable channel conversation ID chosen by the caller. */
    conversationId: string;
    roleId: string;
    content: ClawbotContent;
}
export interface BuiltinClawbotRequest {
    peerId: string;
    conversationId: string;
    roleId: string;
    content: ClawbotContent;
    requestId: string;
}
export type BuiltinClawbotHandler = (request: BuiltinClawbotRequest, signal: AbortSignal) => Promise<void>;
/** Durable, per-conversation FIFO handoff to the first-party ClawBot consumer. */
export declare class BuiltinInboxConsumer {
    private readonly store;
    private readonly bindingEpoch;
    private readonly signal;
    private readonly handle;
    private readonly active;
    private readonly running;
    private readonly waiting;
    private readonly lifetime;
    private timer?;
    private closed;
    constructor(store: SqliteChannelStore, bindingEpoch: string, signal: AbortSignal, handle: BuiltinClawbotHandler);
    enqueue(message: BuiltinInboundMessage): boolean;
    /** Stop new work and resolve once any already-started handoffs have settled. */
    close(): void;
    settle(): Promise<void>;
    private wakePending;
    private wake;
    private drain;
    private drainConversation;
}
export {};
