import type { Context } from '@deepseek-ai/cordis';
import { type RoleLocaleKey } from './roles-panel.js';
import { type MessageHistoryLocaleKey } from './message-history-panel.js';
type WeixinLocaleKey = 'title' | 'connectTitle' | 'connectionTab' | 'rolesNeedBinding' | 'goToConnection' | 'status' | 'disconnected' | 'starting' | 'waiting' | 'scanned' | 'needVerification' | 'connected' | 'error' | 'cancel' | 'verify' | 'disconnect' | 'disconnectPrompt' | 'disconnectConfirm' | 'disconnectCancel' | 'verifyHint' | 'botId' | 'requestFailed' | 'qrAlt' | 'qrMissing' | 'scanHint' | 'working' | 'statusChecking' | 'refreshQr' | RoleLocaleKey | MessageHistoryLocaleKey;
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
