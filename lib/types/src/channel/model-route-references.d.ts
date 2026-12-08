import type { RouteDecision } from './contract.js';
import type { RoutingInput } from './router.js';
/** Only offered candidates receive model-visible references. History cannot add a destination. */
export declare function compactRouteInput(input: RoutingInput): {
    input: RoutingInput;
    restoreDecision(value: RouteDecision): RouteDecision;
};
