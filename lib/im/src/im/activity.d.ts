import type { Context } from '@deepseek-ai/cordis';
import type { Auth } from '../ilink.js';
/** Attach Weixin typing indicators to native DSH activity. */
export declare function installActivity(ctx: Context, botId: string, auth: Auth, getToken: (messageId: string) => string | undefined): {
    dispose(): void;
};
