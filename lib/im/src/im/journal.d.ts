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
    control: boolean;
};
/** One owner per database. Freeze membership before I/O so retries use the same IM event key. */
export declare class Journal {
    private owner;
    private db;
    constructor(path: string, owner: string, bot: string, cursor?: string);
    close(): void;
    private transaction;
    resources(): ResourceRecord[];
    storeResource(entry: ResourceRecord): void;
    removeResource(id: string): void;
    replies(): [string, string][];
    get cursor(): string;
    get waiting(): string | undefined;
    get count(): number;
    /** Messages that can be downloaded before delivery freezes a batch. */
    pending(limit?: number): Original[];
    accept(messages: InboundMessage[], cursor: string | undefined, busy: boolean, now?: number, batching?: boolean): Original[];
    /** Return the remaining quiet period or freeze the next batch for delivery. */
    take(control: boolean, windowMs: number, now?: number, options?: {
        attachmentDebounceMs?: number;
        voiceDebounceMs?: number;
        maxDebounceMs?: number;
    }): Batch | number | undefined;
    /** DSH owns the durable event now. Never replay admitted work, even if the host restarts mid-turn. */
    admitted(id: string, wait: boolean): void;
    finish(id: string, interrupted?: boolean): void;
}
