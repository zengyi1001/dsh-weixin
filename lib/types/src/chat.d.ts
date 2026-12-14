import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { type Auth } from './ilink.js';
import { type Destination } from './tools.js';
import { type DeliveryQueue } from './channel/delivery.js';
import type { SqliteChannelStore } from './channel/store.js';
type RouteInbound = (text: string, contextToken: string, messageId: string, options: {
    media: boolean;
    mediaNames?: string[];
}) => Promise<boolean>;
interface ChatRouting {
    routeInbound?: RouteInbound;
    installAgentTools?(ctx: Context, current: () => boolean): {
        has(name: string): boolean;
        dispose(): void;
    } | undefined;
    builtinInbox?: BuiltinInboxOptions | Promise<BuiltinInboxOptions | undefined>;
}
interface BuiltinInboxOptions {
    store: SqliteChannelStore;
    delivery?: DeliveryQueue;
    bindingEpoch: string;
}
export interface ChatOptions {
    ownerInteractions: boolean;
    ownerScheduledPush: boolean;
    ownerWorkspace?: string;
}
export declare const ALLOWED_WEIXIN_TOOLS: Set<string>;
export declare function restrictWeixinAgent(agent: Agent, allowTargetedSend?: boolean): void;
export declare function channelWorkspace(): Promise<string>;
export declare function ownerDestination(ctx: Context, auth: Auth): Promise<Destination | undefined>;
export declare function runChats(ctx: Context, auth: Auth, signal: AbortSignal, options: ChatOptions, routing?: ChatRouting | RouteInbound): Promise<void>;
export {};
