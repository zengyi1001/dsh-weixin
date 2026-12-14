export type SessionTargetMode = 'auto' | 'pinned' | 'inbox';
export type PinnedUnavailablePolicy = 'reject' | 'fallback_auto';
export type WeixinAccountConnectionState = 'connected' | 'connecting' | 'expired' | 'disabled' | 'error';
export interface WeixinAccountRouting {
    mode: SessionTargetMode;
    allowPinnedSession: boolean;
    pinnedSessionId?: string;
    pinnedSessionTitle?: string;
    inboxTargetId?: string;
    inboxGrantId?: string;
    onPinnedUnavailable: PinnedUnavailablePolicy;
}
export interface WeixinAccountConfig {
    accountId: string;
    bindingEpoch: string;
    label: string;
    enabled: boolean;
    allowPush: boolean;
    routing: WeixinAccountRouting;
    inboundPlugins: string[];
    revision: number;
    createdAt: number;
    updatedAt: number;
}
export interface WeixinAccountConfigUpdate {
    label?: string;
    enabled?: boolean;
    allowPush?: boolean;
    routing?: WeixinAccountRouting;
    inboundPlugins?: string[];
    expectedRevision: number;
}
export interface WeixinAccountView {
    accountId: string;
    bindingEpoch: string;
    botId?: string;
    ownerId?: string;
    label: string;
    enabled: boolean;
    allowPush: boolean;
    state: WeixinAccountConnectionState;
    error?: string;
    canPush: boolean;
    routing: WeixinAccountRouting;
    inboundPlugins: string[];
    revision: number;
    createdAt: number;
    updatedAt: number;
}
export interface BindSessionView {
    state: 'idle' | 'starting' | 'waiting' | 'scanned' | 'need-verification' | 'error';
    accountId?: string;
    qr?: string;
    error?: string;
}
export interface AccountsOverview {
    accounts: WeixinAccountView[];
    bind: BindSessionView;
    inboxTargets?: Array<{
        id: string;
        plugin: string;
        title: string;
    }>;
    plugins: Array<{
        id: string;
        title: string;
        inbound: boolean;
        push: boolean;
    }>;
}
export interface DshSessionOption {
    sessionId: string;
    workspace: string;
    title: string;
    cwd?: string;
    updatedAt: number;
    active: boolean;
}
export declare function defaultAccountRouting(): WeixinAccountRouting;
export declare function normalizeAccountRouting(input?: Partial<WeixinAccountRouting> | null): WeixinAccountRouting;
