import type { Context } from '@deepseek-ai/cordis';
type WeixinLocaleKey = 'title' | 'connectTitle' | 'connectedTitle' | 'status' | 'disconnected' | 'starting' | 'waiting' | 'scanned' | 'needVerification' | 'connected' | 'error' | 'cancel' | 'verify' | 'disconnect' | 'disconnectPrompt' | 'disconnectConfirm' | 'disconnectCancel' | 'verifyHint' | 'botId' | 'requestFailed' | 'qrAlt' | 'qrMissing' | 'scanHint' | 'working' | 'statusChecking' | 'refreshQr' | 'settingsTitle' | 'settingsDescription' | 'promptLabel' | 'promptHint' | 'promptCount' | 'modelLabel' | 'followDefaultModel' | 'defaultModel' | 'noModels' | 'reasoningLabel' | 'providerDefault' | 'saveSettings' | 'settingsLoading' | 'settingsSaving' | 'settingsSaved' | 'settingsFailed' | 'promptTooLong' | 'retrySettings' | 'savedRouteUnavailable' | 'savedReasoningUnavailable';
declare module '@deepseek-ai/dsh-client-ui-slots' {
    interface LocaleNamespaceMap {
        /** Weixin account connection page. */
        weixin: WeixinLocaleKey;
    }
}
/** Required Client services. */
export declare const inject: string[];
/** Register the Weixin page and its sidebar launcher. */
export declare function apply(ctx: Context): void;
export {};
