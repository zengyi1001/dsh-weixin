import type { ImConnectorPlatform } from '@deepseek-ai/dsh-im-connector';
import z from '@deepseek-ai/schemastery';
import { type Auth } from '../ilink.js';
export declare function registration(auth: Auth & {
    cursor?: string;
}): {
    appId: string;
    owner: string;
    secret: string;
};
export interface ChannelOptions {
    attachmentDebounceMs?: number;
    voiceDebounceMs?: number;
    maxDebounceMs?: number;
    debounceMs?: number;
    mediaTimeoutMs?: number;
    mediaIdleTimeoutMs?: number;
    verifyPin?: boolean;
    errorNotices?: boolean;
    replyProgressMessages?: boolean;
}
export declare const channelOptions: z<Schemastery.ObjectS<NoInfer<{
    attachmentDebounceMs: z<number, number, "plain">;
    voiceDebounceMs: z<number, number, "plain">;
    maxDebounceMs: z<number, number, "plain">;
    debounceMs: z<number, number, "plain">;
    mediaTimeoutMs: z<number, number, "plain">;
    mediaIdleTimeoutMs: z<number, number, "plain">;
    verifyPin: z<boolean, boolean, "plain">;
    errorNotices: z<boolean, boolean, "plain">;
    replyProgressMessages: z<boolean, boolean, "plain">;
}>>, Schemastery.ObjectT<NoInfer<{
    attachmentDebounceMs: z<number, number, "plain">;
    voiceDebounceMs: z<number, number, "plain">;
    maxDebounceMs: z<number, number, "plain">;
    debounceMs: z<number, number, "plain">;
    mediaTimeoutMs: z<number, number, "plain">;
    mediaIdleTimeoutMs: z<number, number, "plain">;
    verifyPin: z<boolean, boolean, "plain">;
    errorNotices: z<boolean, boolean, "plain">;
    replyProgressMessages: z<boolean, boolean, "plain">;
}>>, "plain">;
export declare function weixinPlatform(profile: string, defaults?: ChannelOptions): ImConnectorPlatform<ChannelOptions>;
