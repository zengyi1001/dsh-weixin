import type { Context } from '@deepseek-ai/cordis';
import type { WeixinChannelRouter } from './router.js';
import { type ChannelBinding, type ChannelRuntime } from './service.js';
interface InboundOptions {
    media?: boolean;
    mediaNames?: string[];
}
export declare class ChannelInbound {
    private readonly ctx;
    private readonly runtime;
    private readonly modelRouter?;
    private readonly decisions;
    private readonly active;
    private readonly tails;
    constructor(ctx: Context, runtime: ChannelRuntime, modelRouter?: WeixinChannelRouter | undefined);
    settle(): Promise<void>;
    receive(binding: ChannelBinding, text: string, token: string, messageId?: string, options?: InboundOptions): Promise<boolean>;
    receiveInbox(binding: ChannelBinding, text: string, token: string, messageId: string, attachments: string[]): boolean;
    private route;
    private routeExclusive;
    private dispatch;
}
export {};
