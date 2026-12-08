import type { Context } from '@deepseek-ai/cordis';
import type { WeixinChannelRouter } from './router.js';
export type RoutingModelErrorReason = 'invalid_json' | 'invalid_decision' | 'incomplete' | 'provider_error' | 'output_limit';
/** Safe, structured failure from the model-only channel routing step. */
export declare class RoutingModelError extends Error {
    readonly reason: RoutingModelErrorReason;
    readonly finishKind?: string;
    readonly attempts?: number;
    constructor(reason: RoutingModelErrorReason, finishKind?: string, attempts?: number);
}
/** The channel's default DSH model router. Host adapters can provide their own decision service. */
export declare function createChannelModelRouter(ctx: Context): WeixinChannelRouter;
