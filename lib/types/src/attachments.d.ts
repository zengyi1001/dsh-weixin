import type { Context } from '@deepseek-ai/cordis';
import type { UserMessage } from '@deepseek-ai/dsh-session';
import type { InboundMessage } from './ilink.js';
type Block = UserMessage['content'][number];
export declare function admitWeixinMessage(ctx: Context, message: InboundMessage, signal: AbortSignal): Promise<Block[]>;
export {};
