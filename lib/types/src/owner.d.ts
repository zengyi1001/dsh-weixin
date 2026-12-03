import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
export declare class OwnerInteraction {
    private readonly lifetime;
    private readonly pending;
    constructor(lifetime: AbortSignal);
    /** Consume one authenticated owner reply, including late or invalid responses. */
    answer(text: string): boolean;
    install(ctx: Context, agent: Agent, getSend: () => ((text: string, signal: AbortSignal) => Promise<void>) | undefined): void;
    private request;
}
