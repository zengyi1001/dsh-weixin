import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import type { SqliteChannelStore } from '../channel/store.js';
import type { AccountConfigStore } from './store.js';
import type { DshSessionOption, SessionTargetMode } from './types.js';
export interface InboundRouteInput {
    accountId: string;
    bindingEpoch: string;
    peerId: string;
    messageId: string;
    contextToken: string;
    text: string;
    content: ContentBlock[];
    attachments?: string[];
}
export interface InboundRouteOutcome {
    outcome: 'queued' | 'ignored' | 'rejected';
    reason?: string;
    sessionId?: string;
    mode?: SessionTargetMode;
    fallback?: boolean;
}
export interface DeliverReplyInput {
    accountId: string;
    peerId: string;
    contextToken: string;
    text: string;
    requestId?: string;
    sessionId?: string;
}
export interface SessionRouterDeps {
    ctx: Context;
    store?: SqliteChannelStore;
    accounts: AccountConfigStore;
    signal: AbortSignal;
    deliverReply(input: DeliverReplyInput): Promise<void>;
    showTyping?(accountId: string, peerId: string, contextToken: string, turnSignal: AbortSignal): Promise<void>;
    installAgentTools?(accountId: string, agentCtx: Context, isWeixinTurn: () => boolean): {
        has(name: string): boolean;
        dispose(): void;
    } | undefined;
    workspaceDir?: () => Promise<string>;
    autoSessionIdStore?: {
        get(key: string): string | undefined;
        set(key: string, sessionId: string): void | Promise<void>;
    };
}
export declare function listSelectableSessions(ctx: Context, query?: string): Promise<DshSessionOption[]>;
export declare class WeixinSessionRouter {
    private readonly deps;
    private readonly seen;
    private readonly seenOrder;
    private readonly autoSessions;
    private readonly managed;
    private readonly opening;
    private readonly pendingBySession;
    private readonly activeBySession;
    private readonly sessionQueues;
    private readonly failureNoticeAt;
    private readonly accountActiveTurns;
    private readonly accountIdleWaiters;
    private readonly consumerTools;
    private readonly detachers;
    constructor(deps: SessionRouterDeps);
    private attachHostListeners;
    isAccountTurnActive(accountId: string): boolean;
    currentWeixinSource(agent: Agent): {
        weixinUserId: string;
        bindingEpoch: string;
        messageId: string;
    } | undefined;
    isBoundPushSession(accountId: string, weixinUserId: string, sessionId: string): boolean;
    waitForAccountTurnIdle(accountId: string, signal?: AbortSignal): Promise<void>;
    private incrementActiveTurn;
    private decrementActiveTurn;
    private rememberSeen;
    private notifyFailureOnce;
    routeInbound(input: InboundRouteInput): Promise<InboundRouteOutcome>;
    private ensurePendingMap;
    private openPinnedSession;
    private attachPinnedSession;
    private autoSessionKey;
    private openAutoSession;
    private attachAutoSession;
    clearAccount(accountId: string): Promise<void>;
    dispose(): Promise<void>;
}
