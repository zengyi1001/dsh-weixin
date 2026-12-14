import type { Context } from '@deepseek-ai/cordis';
import type { Auth } from '../ilink.js';
/** Attach Weixin typing and tool-call lifecycle notifications to native DSH activity. */
export declare function installActivity(ctx: Context, botId: string, auth: Auth, getToken: (messageId: string) => string | undefined, enabledProgress?: boolean, errorNotices?: boolean): {
    getRunId(chatId?: string): string | undefined;
    dispose(): void;
};
