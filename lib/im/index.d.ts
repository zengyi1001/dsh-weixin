import type { Context } from '@deepseek-ai/cordis';
import { type ChannelOptions } from './src/im/platform.js';
export declare const name = "im-connector-weixin";
export declare const inject: string[];
export declare const Config: import("@deepseek-ai/schemastery").default<Schemastery.ObjectS<NoInfer<{
    attachmentDebounceMs: import("@deepseek-ai/schemastery").default<number, number, "plain">;
    voiceDebounceMs: import("@deepseek-ai/schemastery").default<number, number, "plain">;
    maxDebounceMs: import("@deepseek-ai/schemastery").default<number, number, "plain">;
    debounceMs: import("@deepseek-ai/schemastery").default<number, number, "plain">;
    mediaTimeoutMs: import("@deepseek-ai/schemastery").default<number, number, "plain">;
    mediaIdleTimeoutMs: import("@deepseek-ai/schemastery").default<number, number, "plain">;
    verifyPin: import("@deepseek-ai/schemastery").default<boolean, boolean, "plain">;
    errorNotices: import("@deepseek-ai/schemastery").default<boolean, boolean, "plain">;
    replyProgressMessages: import("@deepseek-ai/schemastery").default<boolean, boolean, "plain">;
}>>, Schemastery.ObjectT<NoInfer<{
    attachmentDebounceMs: import("@deepseek-ai/schemastery").default<number, number, "plain">;
    voiceDebounceMs: import("@deepseek-ai/schemastery").default<number, number, "plain">;
    maxDebounceMs: import("@deepseek-ai/schemastery").default<number, number, "plain">;
    debounceMs: import("@deepseek-ai/schemastery").default<number, number, "plain">;
    mediaTimeoutMs: import("@deepseek-ai/schemastery").default<number, number, "plain">;
    mediaIdleTimeoutMs: import("@deepseek-ai/schemastery").default<number, number, "plain">;
    verifyPin: import("@deepseek-ai/schemastery").default<boolean, boolean, "plain">;
    errorNotices: import("@deepseek-ai/schemastery").default<boolean, boolean, "plain">;
    replyProgressMessages: import("@deepseek-ai/schemastery").default<boolean, boolean, "plain">;
}>>, "plain">;
export declare function apply(ctx: Context, config?: ChannelOptions): Promise<void>;
