import type { Context } from '@deepseek-ai/cordis';
import type { WeixinChannelRouter } from './router.js';
/** The channel's default DSH model router. Host adapters can provide their own decision service. */
export declare function createChannelModelRouter(ctx: Context): WeixinChannelRouter;
