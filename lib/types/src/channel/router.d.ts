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
export interface RoutingHistoryEntry {
    text: string;
    reply?: string;
    hasFile?: true;
    interactionId?: string;
    targetId?: string;
}
export interface RoutingClarification {
    text: string;
    question: string;
    options: {
        id: string;
        label: string;
        targetId: string;
        interactionId?: string;
        waitId?: string;
    }[];
}
export interface RoutingInput {
    media?: boolean;
    clarification?: RoutingClarification;
    text: string;
    targets: RoutingTarget[];
    waits: RoutingWait[];
    recent?: RoutingHistoryEntry[];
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
/** The explicit grant only admits requests that name the capability. It does not select a route. */
export declare function namesExplicitCapability(text: string, target: RoutingTarget): boolean;
export declare function validateRoute(value: unknown, input: RoutingInput): RouteDecision | undefined;
