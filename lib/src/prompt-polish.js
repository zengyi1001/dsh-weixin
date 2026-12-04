import { MAX_PROMPT_LENGTH, SettingsError } from './settings.js';
const POLISH_TIMEOUT_MS = 45_000;
const MAX_CONCURRENT_POLISHES = 3;
let activePolishes = 0;
const SYSTEM_PROMPT = [
    'Rewrite the supplied role prompt to make it clearer, more coherent, and easier to follow.',
    'Preserve its language, intent, constraints, and scope. Use the role name only as context.',
    'Never add permissions, tools, authority, or capabilities that the source does not grant.',
    'Return only the rewritten prompt, with no explanation and no code fences.',
].join(' ');
export async function polishPrompt(ctx, input, requestSignal) {
    if (!input.prompt.trim())
        throw new SettingsError('请先填写系统提示词再润色。', 'prompt-empty');
    if (input.prompt.length > MAX_PROMPT_LENGTH)
        throw new SettingsError('系统提示词最多 8000 个字符。');
    if (activePolishes >= MAX_CONCURRENT_POLISHES) {
        throw new SettingsError('润色请求较多，请稍后重试。', 'polish-busy');
    }
    activePolishes += 1;
    const timeout = AbortSignal.timeout(POLISH_TIMEOUT_MS);
    const signal = AbortSignal.any([requestSignal, timeout]);
    try {
        const selected = input.model ?? ctx.agentDefaultModel.currentSelection();
        let result = '';
        let finishReason;
        try {
            for await (const chunk of ctx.llm.stream({
                provider: selected.provider,
                model: selected.model,
                ...(selected.reasoningEffort ? { reasoningEffort: selected.reasoningEffort } : {}),
                system: SYSTEM_PROMPT,
                messages: [{ role: 'user', content: [{ type: 'text', text: JSON.stringify({ roleName: input.name, prompt: input.prompt }) }] }],
                tools: [],
                signal,
            })) {
                signal.throwIfAborted();
                if (chunk.type === 'text-delta')
                    result += chunk.text;
                if (chunk.type === 'finish')
                    finishReason = chunk.reason.kind;
                if (result.length > MAX_PROMPT_LENGTH) {
                    throw new SettingsError('润色结果过长，请缩短原提示词后重试。', 'polish-too-long');
                }
            }
            signal.throwIfAborted();
        }
        catch (error) {
            if (error instanceof SettingsError)
                throw error;
            if (requestSignal.aborted)
                throw requestSignal.reason;
            if (timeout.aborted)
                throw new SettingsError('润色请求超时，请稍后重试。', 'polish-timeout');
            throw new SettingsError('暂时无法润色提示词，请稍后重试。', 'polish-failed');
        }
        const prompt = result.trim();
        if (!prompt)
            throw new SettingsError('模型没有返回有效的润色结果，请重试。', 'polish-empty');
        if (finishReason !== 'stop') {
            throw new SettingsError('润色结果未完整生成，请缩短原提示词后重试。', 'polish-empty');
        }
        return { prompt };
    }
    finally {
        activePolishes -= 1;
    }
}
