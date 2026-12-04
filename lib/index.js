import { applyWeixin } from './src/plugin.js';
export const name = 'dsh-weixin';
export const inject = ['agents', 'credentials', 'agentDefaultModel', 'llm', 'systemPrompt', 'tools', 'approval', 'userQuestions'];
export function apply(ctx, config) {
    applyWeixin(ctx, config);
}
