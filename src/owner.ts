import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-user-approval'
import type { AskUserQuestionAnswer, AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions/types'
import { randomBytes } from 'node:crypto'

const COMMAND = /^\/(approve|deny|answer)\s+([0-9a-f]{16})(?:\s+([\s\S]*))?$/u
const WAIT_MS = 120_000
const APPROVAL_LABELS = new Map([['weixin_weather', '实时天气'], ['weixin_web_search', '网页搜索']])

type Pending = {
  accept(command: string, value: string): boolean
}

export class OwnerInteraction {
  private readonly pending = new Map<string, Pending>()

  constructor(private readonly lifetime: AbortSignal) {}

  /** Consume one authenticated owner reply, including late or invalid responses. */
  answer(text: string): boolean {
    const match = COMMAND.exec(text)
    if (!match) return false
    const [, command, id, value = ''] = match
    this.pending.get(id)?.accept(command, value)
    return true
  }

  install(ctx: Context, agent: Agent, getSend: () => ((text: string, signal: AbortSignal) => Promise<void>) | undefined): void {
    ctx.on('approval/request', async (request, next) => {
      const send = getSend()
      if (request.agent !== agent || !send) return next()
      const outcome = await this.request<'allowed-once' | 'rejected'>(request.signal, send, id => [
        `DSH 请求批准 ${APPROVAL_LABELS.get(request.toolName) ?? request.toolName}。`,
        request.reason?.slice(0, 800),
        `两分钟内回复 /approve ${id} 批准一次，或 /deny ${id} 拒绝。`,
      ].filter(Boolean).join('\n'), (command, value) => {
        if (value) return undefined
        if (command === 'approve') return 'allowed-once'
        if (command === 'deny') return 'rejected'
        return undefined
      })
      return outcome ?? (request.signal?.aborted ? 'cancelled' : 'unavailable')
    }, { prepend: true })

    ctx.on('user-questions/request', async (request, next) => {
      const send = getSend()
      if (request.agent !== agent || !send) return next()
      const answers = await this.request(request.signal, send, id => formatQuestions(id, request.questions),
        (command, value) => command === 'answer' ? parseAnswers(value, request.questions) : undefined)
      return answers ?? { answers: [] }
    }, { prepend: true })
  }

  private async request<T>(
    parent: AbortSignal | undefined,
    send: (text: string, signal: AbortSignal) => Promise<void>,
    format: (id: string) => string,
    parse: (command: string, value: string) => T | undefined,
  ): Promise<T | undefined> {
    const signal = AbortSignal.any([this.lifetime, AbortSignal.timeout(WAIT_MS), ...(parent ? [parent] : [])])
    if (signal.aborted || this.pending.size >= 10) return undefined
    const id = randomBytes(8).toString('hex')
    let settle!: (value: T | undefined) => void
    const answer = new Promise<T | undefined>(resolve => { settle = resolve })
    const onAbort = () => settle(undefined)
    signal.addEventListener('abort', onAbort, { once: true })
    this.pending.set(id, {
      accept: (command, value) => {
        if (signal.aborted) return false
        const result = parse(command, value)
        if (result === undefined) return false
        this.pending.delete(id)
        settle(result)
        return true
      },
    })
    try {
      await send(format(id), signal)
      return await answer
    } catch {
      return undefined
    } finally {
      this.pending.delete(id)
      signal.removeEventListener('abort', onAbort)
    }
  }
}

function formatQuestions(id: string, questions: AskUserQuestionItem[]): string {
  const lines = questions.map((question, index) => {
    const options = question.options?.map(option => option.label).join(' / ')
    return [`${index + 1}. ${question.question}`, question.detail?.slice(0, 600), options].filter(Boolean).join('\n')
  })
  const example = questions.map(question => {
    if (question.intent?.kind === 'approval') return question.intent.reject
    return question.options?.[0]?.label ?? '你的答案'
  })
  return `DSH 等待你的回答：\n${lines.join('\n\n').slice(0, 3000)}\n\n两分钟内按题目顺序回复 JSON 数组，多选题用子数组。\n/answer ${id} ${JSON.stringify(example)}`
}

function parseAnswers(input: string, questions: AskUserQuestionItem[]): AskUserQuestionAnswer | undefined {
  let values: unknown
  try { values = JSON.parse(input) }
  catch { return undefined }
  if (!Array.isArray(values) || values.length !== questions.length) return undefined
  const answers: AskUserQuestionAnswer['answers'] = []
  for (const [index, question] of questions.entries()) {
    const value: unknown = values[index]
    const labels = question.options?.map(option => option.label) ?? []
    if (question.intent?.kind === 'approval' && value !== question.intent.approve && value !== question.intent.reject) return undefined
    if (Array.isArray(value)) {
      if (!question.multiSelect || value.length === 0 || !value.every(label => typeof label === 'string' && labels.includes(label))) return undefined
      answers.push({ id: question.id, selected: [...new Set<string>(value)] })
    } else if (typeof value === 'string' && labels.includes(value)) {
      answers.push({ id: question.id, selected: [value] })
    } else if (typeof value === 'string' && value.trim() && value.length <= 2000 && question.intent === undefined) {
      answers.push({ id: question.id, selected: [], custom: value })
    } else {
      return undefined
    }
  }
  return { answers }
}
