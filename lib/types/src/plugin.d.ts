import type { Context } from '@deepseek-ai/cordis';
export interface Config {
    channelModelRouting?: boolean;
    ownerInteractions?: boolean;
    ownerScheduledPush?: boolean;
    ownerWorkspace?: string;
}
export declare function applyWeixin(ctx: Context, config?: Config): void;
