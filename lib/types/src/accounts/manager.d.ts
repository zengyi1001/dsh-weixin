import type { Context } from '@deepseek-ai/cordis';
import type { ChannelBinding } from '../channel/service.js';
import type { SqliteChannelStore } from '../channel/store.js';
import { bind, getUpdates, sendText, sendTyping, typingTicket } from '../ilink.js';
import { sendAttachment } from '../media.js';
import type { AccountConfigStore } from './store.js';
import type { WeixinSessionRouter } from './session-router.js';
import type { AccountsOverview, BindSessionView, WeixinAccountConfigUpdate } from './types.js';
export interface AccountManagerDeps {
    ctx: Context;
    store?: SqliteChannelStore;
    accounts: AccountConfigStore;
    router: WeixinSessionRouter;
    signal: AbortSignal;
    terminal?: boolean;
    listInboxTargets?: () => NonNullable<AccountsOverview['inboxTargets']>;
    deliverToInbox?(binding: ChannelBinding, text: string, token: string, messageId: string, attachments: string[]): boolean;
    listPlugins?: () => Array<{
        id: string;
        title: string;
        inbound: boolean;
        push: boolean;
    }>;
    transport?: {
        bind?: typeof bind;
        getUpdates?: typeof getUpdates;
        sendText?: typeof sendText;
        sendAttachment?: typeof sendAttachment;
        typingTicket?: typeof typingTicket;
        sendTyping?: typeof sendTyping;
    };
}
export interface ProactivePushInput {
    text: string;
    source: string;
    businessId?: string;
    weixinUserId: string;
    bindingEpoch: string;
    sessionId: string;
    accountRevision: number;
    fromCurrentTurn?: boolean;
    signal?: AbortSignal;
}
export interface ProactivePushResult {
    eligibleCount: number;
    deliveredCount: number;
    failedCount: number;
}
export declare class WeixinAccountManager {
    private readonly deps;
    private readonly runtime;
    private bindSession;
    private bindView;
    private readonly transport;
    constructor(deps: AccountManagerDeps);
    initialize(): Promise<void>;
    private migrateLegacyAccount;
    private saveAccountIndex;
    private saveAccountAuth;
    listViews(): AccountsOverview;
    primaryBinding(): ChannelBinding | undefined;
    activeBindings(): ChannelBinding[];
    bindingEpochForAccount(accountId: string): string | undefined;
    pushRecipient(weixinUserId: string, bindingEpoch?: string, sessionId?: string): {
        label: string;
        bindingEpoch: string;
        accountRevision: number;
    } | undefined;
    canAgentPush(sessionId: string): boolean;
    bindStatus(): BindSessionView;
    startBind(targetAccountId?: string): BindSessionView;
    submitVerifyCode(code: string): BindSessionView;
    cancelBind(): Promise<BindSessionView>;
    private commitBoundAccount;
    configureAccount(accountId: string, update: WeixinAccountConfigUpdate): Promise<AccountsOverview>;
    disconnectAccount(accountId: string): Promise<AccountsOverview>;
    deliverReply(accountId: string, peerId: string, contextToken: string, text: string, requestId?: string): Promise<void>;
    sendTypingIndicator(accountId: string, peerId: string, contextToken: string, turnSignal: AbortSignal): Promise<void>;
    sendProactivePush(input: ProactivePushInput): Promise<ProactivePushResult>;
    private enqueueOutbound;
    private startPolling;
    private handleInboundMessage;
    private stopPolling;
    close(): Promise<void>;
}
