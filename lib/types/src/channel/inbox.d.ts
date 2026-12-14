import type { ConversationInbox, DispatchRequest, ReplyPrompt } from './contract.js';
import type { ChannelBinding, ChannelRuntime, RegisteredTarget } from './service.js';
import type { InboundClaim, RouteInput } from './store.js';
type ReceivePermission = 'inbound.explicit' | 'inbound.auto';
export declare class InboxRuntime {
    private readonly runtime;
    private readonly listeners;
    private readonly wakeQueue;
    private timer?;
    private readonly ownerContexts;
    private closed;
    constructor(runtime: ChannelRuntime);
    close(): void;
    enqueue(binding: ChannelBinding, token: string, peerMessage: InboundClaim, permission: ReceivePermission, request: DispatchRequest, accessVersion: string, title: string, requireAuto?: boolean, routeTrace?: Pick<RouteInput, 'userText' | 'decision' | 'strategy' | 'outcome'>): boolean;
    forRoute(route: RegisteredTarget): ConversationInbox;
    private wake;
    private wakePending;
    private openClaim;
    private formatClaim;
}
export declare function normalizePrompt(prompt: ReplyPrompt): ReplyPrompt;
export {};
