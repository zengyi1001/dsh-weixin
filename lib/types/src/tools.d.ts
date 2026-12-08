import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { type Attachment } from './media.js';
import type { Auth } from './ilink.js';
import type { RoleToolId } from './settings.js';
export type Destination = {
    to: string;
    contextToken: string;
};
export declare const ROLE_TOOL_NAMES: readonly ["weixin_weather", "weixin_web_search"];
export declare function resolveWorkspace(value: string | undefined): Promise<string | undefined>;
export declare function registerWeixinTools(ctx: Context, agent: Agent, auth: Auth, destination: () => Destination | undefined, lifetime: AbortSignal, ownerMode: boolean, workspace?: string, schedulePush?: boolean, scheduledTurn?: () => boolean, queueAttachment?: (destination: Destination, attachment: Attachment, signal: AbortSignal, callId: string) => Promise<boolean>, rolePolicy?: {
    enabled(tool: RoleToolId): boolean;
    modelProvider(): string | undefined;
}): void;
export declare function mimeForName(name: string): string;
