/** Bounded, account-scoped inbound media prefetching. */
import type { Element } from '@deepseek-ai/cordis-plugin-im-core';
import type { Original } from './journal.js';
import type { createMediaReceiver } from './media.js';
type Receiver = ReturnType<typeof createMediaReceiver>;
/** Shares downloads between warm() and get(), with bounded queued and retained work. */
export declare class MediaPrefetch {
    private readonly media;
    private readonly controller;
    private readonly signal;
    private readonly tasks;
    private readonly queue;
    private readonly activeWork;
    private active;
    private stopped?;
    constructor(media: Receiver, signal: AbortSignal);
    /** Schedule a small look-ahead window. Overflow is skipped to cap retained messages. */
    warm(messages: Original[]): void;
    /** Return the shared conversion promise, scheduling on demand when it was not warmed. */
    get(message: Original): Promise<Element[]>;
    /** Drop references to messages after delivery; in-flight conversions may finish harmlessly. */
    release(messages: Original[]): void;
    /** Abort active downloads and release all queued or cached message references. */
    stop(): Promise<void>;
    private enqueue;
    private trimTracked;
    private pump;
    private runDirect;
    private key;
    private hasMedia;
    private queuedPrefetches;
    private abortError;
}
export {};
