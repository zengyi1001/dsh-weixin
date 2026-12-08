import type { SqliteChannelStore } from './store.js';
export type MessageDirection = 'inbound' | 'outbound';
export interface MessageRecordInput {
    id: string;
    bindingEpoch: string;
    peerId: string;
    direction: MessageDirection;
    source: string;
    status: string;
    text?: string;
    attachments?: string[];
    requestId?: string;
    createdAt?: number;
}
export interface MessageHistoryEntry {
    id: string;
    direction: MessageDirection;
    source: string;
    peer: string;
    status: string;
    text?: string;
    attachments: string[];
    at: number;
    requestId?: string;
    route?: {
        decision: string;
        strategy: string;
        outcome: string;
        capability?: string;
        conversationId?: string;
        requestId?: string;
    };
}
export interface MessageHistoryPage {
    items: MessageHistoryEntry[];
    nextCursor?: string;
}
export interface MessageHistoryDetails {
    message: MessageHistoryEntry;
    related: MessageHistoryEntry[];
}
/** Capture sends that use the transport directly instead of the delivery queue. */
export declare function recordDirectSend(scope: {
    store: SqliteChannelStore;
    bindingEpoch: string;
} | undefined, message: Pick<MessageRecordInput, 'peerId' | 'source' | 'text' | 'attachments' | 'requestId'>, send: () => Promise<void>): Promise<void>;
