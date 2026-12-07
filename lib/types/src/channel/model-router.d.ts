import type { Context } from '@deepseek-ai/cordis';
import type { WeixinChannelRouter } from './router.js';
/** A channel-owned, opt-in DSH model router. External adapters can provide their own decision service. */
export declare function createChannelModelRouter(ctx: Context): WeixinChannelRouter;
