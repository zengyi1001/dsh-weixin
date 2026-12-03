import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Auth } from './ilink.js';
export type Destination = {
    to: string;
    contextToken: string;
};
export declare function resolveWorkspace(value: string | undefined): Promise<string | undefined>;
export declare function registerWeixinTools(ctx: Context, agent: Agent, auth: Auth, destination: () => Destination | undefined, lifetime: AbortSignal, ownerMode: boolean, workspace?: string, schedulePush?: boolean, scheduledTurn?: () => boolean): void;
export declare function mimeForName(name: string): string;
