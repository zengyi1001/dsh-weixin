import type { InboundMessage } from '../ilink.js';
export type ResourceRecord = {
    id: string;
    size: number;
    mime: string;
    expiresAt: number;
    digest: string;
};
export type Original = InboundMessage & {
    message_id: string;
    context_token: string;
};
export type Batch = {
    id: string;
    originals: Original[];
    frozen: boolean;
};
/** One owner per database. Freeze membership before I/O so retries use the same IM event key. */
export declare class Journal {
    private owner;
    private retentionMs;
    private db;
    constructor(path: string, owner: string, bot: string, cursor?: string, retentionMs?: number, legacyReplies?: [string, string][]);
    close(): void;
    private transaction;
    resources(): ResourceRecord[];
    storeResource(entry: ResourceRecord): void;
    removeResource(id: string): void;
    replyToken(id?: string): string | undefined;
    get cursor(): string;
    get count(): number;
    /** Messages that can be downloaded before delivery freezes a batch. */
    pending(limit?: number): Original[];
    accept(messages: InboundMessage[], cursor?: string, now?: number): Original[];
    /** Return the remaining quiet period or propose a FIFO prefix for size checking. */
    take(windowMs: number, now?: number, options?: {
        attachmentDebounceMs?: number;
        voiceDebounceMs?: number;
        maxDebounceMs?: number;
    }): Batch | number | undefined;
    /** Persist the exact prefix before the first receive call. Never resize a replay. */
    freeze(batch: Batch): void;
    /** DSH owns the durable event now. Never replay admitted work, even if the host restarts mid-turn. */
    admitted(id: string): void;
}
