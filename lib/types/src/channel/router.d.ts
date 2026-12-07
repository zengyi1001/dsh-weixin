import type { RouteDecision } from './contract.js';
export interface RoutingTarget {
    targetId: string;
    title: string;
    description: string;
    examples: string[];
    projectLabel?: string;
    alias?: string;
    explicit: boolean;
    auto: boolean;
    canOpen?: boolean;
}
export interface RoutingWait {
    waitId: string;
    interactionId: string;
    targetId: string;
    label: string;
    question: string;
    expectedAnswers?: string[];
}
export interface RoutingInput {
    text: string;
    targets: RoutingTarget[];
    waits: RoutingWait[];
    conversations?: {
        interactionId: string;
        targetId: string;
        title: string;
    }[];
    defaultCapability?: {
        title: string;
        description: string;
        examples: readonly string[];
    };
}
/** A Host adapter for the SuperAgent decision step. It has no dispatch handle. */
export interface WeixinChannelRouter {
    decide(input: RoutingInput, signal: AbortSignal): Promise<unknown>;
}
declare module '@deepseek-ai/cordis' {
    interface Context {
        weixinChannelRouter: WeixinChannelRouter;
    }
}
export declare function exactRoute({ text, targets, waits }: RoutingInput): {
    decision: RouteDecision;
    requireAuto: boolean;
} | undefined;
export declare function validateRoute(value: unknown, input: RoutingInput): RouteDecision | undefined;
