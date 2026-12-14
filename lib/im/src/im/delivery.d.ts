import type { Batch, Journal, Original } from './journal.js';
import type { InboundMessage } from '../ilink.js';
type Hooks = {
    prepare(batch: Batch): Promise<{
        batch: Batch;
        send(): Promise<void>;
    }>;
    warm?(messages: Original[]): void;
    failed(error: unknown): void;
    retry(error: unknown): void;
};
/** Persist and acknowledge inbound events without coupling delivery to agent state. */
export declare class Delivery {
    private journal;
    private windowMs;
    private hooks;
    private windows;
    private timer?;
    private active?;
    private stopped;
    private retryAt;
    constructor(journal: Journal, windowMs: number, hooks: Hooks, windows?: Parameters<Journal['take']>[2]);
    accept(messages: InboundMessage[], cursor?: string): void;
    private fail;
    private schedule;
    private pump;
    private dispatch;
    stop(): Promise<void>;
}
export {};
