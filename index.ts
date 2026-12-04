import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-user-questions'
import { applyWeixin, type Config } from './src/plugin.js'

export const name = 'dsh-weixin'
export const inject = ['agents', 'credentials', 'agentDefaultModel', 'llm', 'systemPrompt', 'tools', 'approval', 'userQuestions']

export function apply(ctx: Context, config?: Config): void {
  applyWeixin(ctx, config)
}
