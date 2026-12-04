import type { Context } from '@deepseek-ai/cordis';
import type { ModelSelection } from '@deepseek-ai/dsh-agent';
export interface WeixinSettings {
    readonly prompt: string;
    readonly model: Readonly<ModelSelection> | null;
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
}
export declare class WeixinSettingsStore {
    private readonly ctx;
    private settings;
    private saving;
    constructor(ctx: Context);
    get current(): WeixinSettings;
    load(): Promise<void>;
    page(signal: AbortSignal): Promise<SettingsPage>;
    save(payload: unknown, signal: AbortSignal): Promise<WeixinSettings>;
    private validateModel;
}
export {};
