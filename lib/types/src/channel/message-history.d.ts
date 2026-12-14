import type { SqliteChannelStore } from './store.js';
export type MessageDirection = 'inbound' | 'outbound';
export interface MessageRecordInput {
    id: string;
    bindingEpoch: string;
    peerId: string;
    direction: MessageDirection;
    source: string;
    businessId?: string;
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
        businessId?: string;
        conversationId?: string;
        title?: string;
        requestId?: string;
    };
}
export interface MessageHistoryBusiness {
    id: string;
    name: string;
}
export interface MessageHistoryGroup {
    id: string;
    title: string;
    kind: 'conversation' | 'push' | 'unthreaded';
    at: number;
    preview?: string;
}
export interface MessageHistoryGroupsPage {
    items: MessageHistoryGroup[];
    nextCursor?: string;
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
} | undefined, message: Pick<MessageRecordInput, 'peerId' | 'source' | 'text' | 'attachments' | 'requestId' | 'businessId'>, send: () => Promise<void>): Promise<void>;
