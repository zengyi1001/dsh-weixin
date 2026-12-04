import type { ModelSelection } from '@deepseek-ai/dsh-agent';
import type { Context } from '@deepseek-ai/cordis';
export declare function polishPrompt(ctx: Context, input: {
    name: string;
    prompt: string;
    model: Readonly<ModelSelection> | null;
}, requestSignal: AbortSignal): Promise<{
    prompt: string;
}>;
