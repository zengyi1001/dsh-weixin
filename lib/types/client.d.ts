import type { Context } from '@deepseek-ai/cordis';
import type { MessageHistoryLocaleKey } from './message-history-panel.js';
type WeixinLocaleKey = 'title' | 'usersTab' | 'pluginsTab' | MessageHistoryLocaleKey;
declare module '@deepseek-ai/dsh-client-ui-slots' {
    interface LocaleNamespaceMap {
        weixin: WeixinLocaleKey;
    }
}
export declare const inject: string[];
export declare function apply(ctx: Context): void;
export {};
