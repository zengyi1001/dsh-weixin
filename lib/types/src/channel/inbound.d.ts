import type { Context } from '@deepseek-ai/cordis';
import { type RoutingInput, type WeixinChannelRouter } from './router.js';
import type { ChannelBinding, ChannelRuntime } from './service.js';
export declare class ChannelInbound {
    private readonly ctx;
    private readonly runtime;
    private readonly modelRouter?;
    private readonly defaultCapability?;
    private readonly decisions;
    private readonly active;
    private readonly tails;
    constructor(ctx: Context, runtime: ChannelRuntime, modelRouter?: WeixinChannelRouter | undefined, defaultCapability?: RoutingInput['defaultCapability']);
    settle(): Promise<void>;
    receive(binding: ChannelBinding, text: string, token: string, messageId?: string, options?: {
        media?: boolean;
        clawbotConversationId?: string;
    }): Promise<boolean>;
    private route;
    private dispatch;
}
