import type { RouteDecision } from './contract.js';
import { type RoutingInput, type WeixinChannelRouter } from './router.js';
export declare class WeixinSuperAgent {
    private readonly model?;
    constructor(model?: WeixinChannelRouter | undefined);
    decide(input: RoutingInput, signal: AbortSignal): Promise<RouteDecision | undefined>;
}
