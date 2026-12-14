import type { Context } from '@deepseek-ai/cordis';
/** Only short, complete, read-only lookup requests are eligible for phone approval. */
export declare function lookupDescription(name: string, args: string): string | undefined;
export declare function installApprovals(ctx: Context): void;
