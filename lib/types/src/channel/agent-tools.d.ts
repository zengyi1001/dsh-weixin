import type { Context } from '@deepseek-ai/cordis';
import { type ToolDefinition } from '@deepseek-ai/dsh-tools';
/** Lifecycle bridge for tools explicitly contributed by identity-proven consumers. */
export declare class ChannelAgentTools {
    private readonly consumers;
    private readonly names;
    private readonly installations;
    register(consumerId: string, definitions: readonly ToolDefinition[]): () => void;
    has(consumerId: string): boolean;
    install(ctx: Context, canUse: (consumerId: string) => boolean): {
        has(name: string): boolean;
        dispose(): void;
    };
    private allowed;
    private registerInScope;
}
