import type { Context } from '@deepseek-ai/cordis';
export interface Config {
    ownerInteractions?: boolean;
    ownerScheduledPush?: boolean;
    ownerWorkspace?: string;
}
export declare function applyWeixin(ctx: Context, config?: Config): void;
