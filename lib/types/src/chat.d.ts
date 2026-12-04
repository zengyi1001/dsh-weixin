import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { type Auth } from './ilink.js';
import { type WeixinSettingsStore } from './settings.js';
import { type Destination } from './tools.js';
export interface ChatOptions {
    ownerInteractions: boolean;
    ownerScheduledPush: boolean;
    ownerWorkspace?: string;
}
export declare const ALLOWED_WEIXIN_TOOLS: Set<string>;
export declare function restrictWeixinAgent(agent: Agent): void;
export declare function channelWorkspace(): Promise<string>;
export declare function ownerDestination(ctx: Context, auth: Auth): Promise<Destination | undefined>;
export declare function runChats(ctx: Context, auth: Auth, signal: AbortSignal, options: ChatOptions, settings: WeixinSettingsStore): Promise<void>;
