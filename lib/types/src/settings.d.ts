import type { Context } from '@deepseek-ai/cordis';
import type { ModelSelection } from '@deepseek-ai/dsh-agent';
import type { Auth } from './ilink.js';
export declare const MAX_PROMPT_LENGTH = 8000;
export declare const DEFAULT_ROLE_ID = "default";
export declare const ROLE_TOOL_IDS: readonly ["weather", "web-search"];
export type RoleToolId = typeof ROLE_TOOL_IDS[number];
export interface WeixinSettings {
    readonly prompt: string;
    readonly model: Readonly<ModelSelection> | null;
}
export interface WeixinRole extends WeixinSettings {
    readonly id: string;
    readonly name: string;
    readonly tools?: readonly RoleToolId[];
}
interface ModelOption {
    provider: string;
    providerLabel: string;
    model: string;
    label: string;
    reasoningEfforts: {
        id: string;
        label: string;
    }[];
}
export interface SettingsPage {
    settings: WeixinSettings;
    defaultModel: ModelSelection;
    models: ModelOption[];
}
export declare class SettingsError extends Error {
    readonly code: string;
    constructor(message: string, code?: string);
}
export declare function roleNameKey(name: string): string;
export declare function readRoleSelection(ctx: Context, auth: Auth, sender: string): Promise<string>;
export declare function writeRoleSelection(ctx: Context, auth: Auth, sender: string, roleId: string): Promise<void>;
export declare class WeixinSettingsStore {
    private readonly ctx;
    private rolesValue;
    private saving;
    constructor(ctx: Context);
    get roles(): readonly WeixinRole[];
    role(id: string): WeixinRole | undefined;
    load(): Promise<void>;
    page(signal: AbortSignal): Promise<SettingsPage>;
    save(payload: unknown, signal: AbortSignal): Promise<WeixinRole>;
    private validateModel;
}
export declare function parsePolishInput(payload: unknown): {
    name: string;
    prompt: string;
    model: Readonly<ModelSelection> | null;
};
export {};
