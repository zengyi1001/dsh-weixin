/** Native DSH 0.3 Satori adapter for owner-only Weixin direct messages. */
import { Adapter, PlatformError, type Mode, type PrepareContext, type ResolvedResource, type ResourceKind, type ResourceRef, type SendContext, type SentPart, type Target } from '@deepseek-ai/cordis-plugin-im-core';
import type { Context } from '@deepseek-ai/cordis';
import { type MediaTypes } from './media.js';
import { type Auth } from '../ilink.js';
export declare const DEFAULT_DEBOUNCE_MS = 3500;
/** Configuration passed by the Weixin account connector. */
export interface WeixinConfig extends Auth {
    /** Account identity used for the stable Satori login id. */
    botId: string;
    /** Only this user may create inbound chats or receive outbound messages. */
    ownerId: string;
    progress?: boolean;
    resourceDir?: string;
    journalPath?: string;
    debounceMs?: number;
    attachmentDebounceMs?: number;
    voiceDebounceMs?: number;
    maxDebounceMs?: number;
    errorNotices?: boolean;
    mediaDownload?: {
        timeoutMs: number;
        idleTimeoutMs: number;
    };
    replies?: [string, string][];
    cursor?: string;
}
/** Weixin iLink adapter. It deliberately exposes only the account owner's direct chat. */
export declare class WeixinBot extends Adapter<WeixinConfig, {
    media: Mode<MediaTypes>;
}> {
    readonly modes: {
        media: Mode<MediaTypes>;
    };
    readonly modeOrder: readonly ["media"];
    private activity?;
    private rewrite?;
    private journal?;
    private delivery?;
    private prefetch?;
    private abort?;
    private polling?;
    private readonly contextTokens;
    constructor(ctx: Context, config: WeixinConfig);
    upload(_ref: ResourceRef, _scope: string, _ctx: PrepareContext): Promise<ResolvedResource>;
    resourceScope(target: Target, _kind: ResourceKind): string;
    classify(error: unknown): PlatformError;
    sendPayload(payload: unknown, target: Target, ctx: SendContext): Promise<SentPart>;
    private cleanup?;
    stop(): Promise<void>;
    connect(): Promise<void>;
    private startIntake;
    disconnect(): Promise<void>;
    private shutdown;
    private assertOwnerTarget;
    private deliverBatch;
    private poll;
}
export default WeixinBot;
