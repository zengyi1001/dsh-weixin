import type { DatabaseSync } from 'node:sqlite';
import { type WeixinAccountConfig, type WeixinAccountConfigUpdate, type WeixinAccountRouting } from './types.js';
export interface CreateAccountConfigInput {
    accountId: string;
    bindingEpoch: string;
    label: string;
    enabled?: boolean;
    allowPush?: boolean;
    routing?: Partial<WeixinAccountRouting>;
    inboundPlugins?: string[];
    now?: number;
}
export declare class AccountConfigStore {
    private readonly db;
    constructor(db: DatabaseSync);
    private ensureSchema;
    list(): WeixinAccountConfig[];
    get(accountId: string): WeixinAccountConfig | undefined;
    getByBindingEpoch(bindingEpoch: string): WeixinAccountConfig | undefined;
    create(input: CreateAccountConfigInput): WeixinAccountConfig;
    updateBindingEpoch(accountId: string, bindingEpoch: string, now?: number): WeixinAccountConfig;
    update(accountId: string, patch: WeixinAccountConfigUpdate, now?: number): WeixinAccountConfig;
    delete(accountId: string): boolean;
    countAccountsPinnedTo(sessionId: string): number;
}
