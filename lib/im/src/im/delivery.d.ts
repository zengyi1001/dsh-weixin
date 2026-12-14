import type { Batch, Journal, Original } from './journal.js';
import type { InboundMessage } from '../ilink.js';
type Stage = 'busy' | 'idle' | 'interrupted';
type Hooks = {
    deliver(batch: Batch): Promise<void>;
    stage(id: string): Stage;
    busy?(): boolean;
    warm?(messages: Original[]): void;
    failed(error: unknown): void;
    retry(error: unknown): void;
};
/** Never hold the IM waterfall open waiting for another message or for an agent. */
export declare class Delivery {
    private journal;
    private windowMs;
    private hooks;
    private windows;
    private timer?;
    private active;
    private stopped;
    private blockedUntil;
    constructor(journal: Journal, windowMs: number, hooks: Hooks, windows?: Parameters<Journal['take']>[3]);
    accept(messages: InboundMessage[], cursor?: string): void;
    private fail;
    private schedule;
    private pump;
    stop(): Promise<void>;
}
export {};
