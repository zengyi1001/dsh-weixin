import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolRegistrationOptions, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-user-questions'
import type {} from '@deepseek-ai/dsh-schedule'
import { constants } from 'node:fs'
import { link, open, realpath, stat, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { sendAttachment, type Attachment } from './media.js'
import type { Auth } from './ilink.js'
import { queryWeather, searchWeb } from './online-tools.js'
import type { RoleToolId } from './settings.js'

const SEND_LIMIT = 16 * 1024 * 1024
const TEXT_LIMIT = 128 * 1024

export type Destination = { to: string; contextToken: string }
export const ROLE_TOOL_NAMES = ['weixin_weather', 'weixin_web_search'] as const

export async function resolveWorkspace(value: string | undefined): Promise<string | undefined> {
  if (!value) return undefined
  if (!isAbsolute(value)) throw new Error('ownerWorkspace must be an absolute directory')
  const directory = await realpath(value)
  if (!(await stat(directory)).isDirectory() || dirname(directory) === directory) {
    throw new Error('ownerWorkspace must name a dedicated directory')
  }
  return directory
}

export function registerWeixinTools(
  ctx: Context,
  agent: Agent,
  auth: Auth,
  destination: () => Destination | undefined,
  lifetime: AbortSignal,
  ownerMode: boolean,
  workspace?: string,
  schedulePush = false,
  scheduledTurn: () => boolean = () => false,
  queueAttachment?: (destination: Destination, attachment: Attachment, signal: AbortSignal, callId: string) => Promise<boolean>,
  rolePolicy?: { enabled(tool: RoleToolId): boolean; modelProvider(): string | undefined },
): void {
  const names = new Set<string>()
  ctx.tools.restrict({ allow: [] })
  ctx.tools.guard(exec => {
    if (names.has(exec.name) && (exec.agent !== agent || !destination() || lifetime.aborted)) {
      return { reason: 'Only the current Weixin turn can use its scoped Weixin tools' }
    }
    return undefined
  })

  function register(
    name: string,
    description: string,
    properties: Record<string, unknown>,
    required: string[],
    execute: (args: Record<string, unknown>, exec: ToolRunContext) => Promise<string>,
    options?: ToolRegistrationOptions,
  ): void {
    names.add(name)
    ctx.tools.register({
      name, description,
      parameters: { type: 'object', properties, required, additionalProperties: false },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
      async execute(args, exec) {
        if (typeof args !== 'object' || args === null || Array.isArray(args)) throw new Error('Invalid tool arguments')
        return execute(args as Record<string, unknown>, exec)
      },
    }, options)
  }

  register('weixin_send_document',
    'Send a newly generated text document to this conversation. The content must come from the conversation or from tools already authorized for this turn.',
    { name: { type: 'string' }, content: { type: 'string' } }, ['name', 'content'], async (args, exec) => {
      const name = filename(args.name)
      const text = stringArg(args.content, TEXT_LIMIT)
      if (!/\.(txt|md|csv|json)$/iu.test(name)) throw new Error('Use a .txt, .md, .csv or .json filename')
      await sendFile({ name, bytes: Buffer.from(text), mime: 'text/plain' }, exec)
      return `Sent ${name}.`
    })

  if (rolePolicy && auth.ownerId) {
    const permitted = (tool: RoleToolId) => rolePolicy.enabled(tool) && !scheduledTurn()
      && !lifetime.aborted && destination()?.to === auth.ownerId
    const requireRoleTool = (tool: RoleToolId) => {
      if (!permitted(tool)) throw new Error('此角色的工具已关闭，或当前微信会话已结束。')
    }
    const locationSchema = { type: 'string', description: 'The city or locality named by the user, optionally with a country.' }
    register('weixin_weather',
      'Look up current weather and today’s forecast for a city. Ask for the city if the user did not specify it. The verified owner approves this one lookup in Weixin. Cite the returned source and timestamp.',
      { location: locationSchema }, ['location'], async (args, exec) => {
        requireRoleTool('weather')
        const location = onlineInput(args.location, 80)
        const signal = signalOf(exec)
        await approve(exec, `允许本次向 Open-Meteo 查询「${location}」的天气吗？将发送此地名。`, signal)
        requireRoleTool('weather')
        return queryWeather(location, signal)
      }, { when: activation => activation.agent === agent && permitted('weather') })
    register('weixin_web_search',
      'Search the public web for up-to-date information through DSH. Use a specific query based on the user’s request. The verified owner approves this exact query in Weixin. Cite returned links.',
      { query: { type: 'string', description: 'A short public search query, without local files or credentials.' } },
      ['query'], async (args, exec) => {
        requireRoleTool('web-search')
        const query = onlineInput(args.query, 300)
        const signal = signalOf(exec)
        const provider = rolePolicy.modelProvider()
        await approve(exec, `允许本次网页搜索吗？将向 DSH 的搜索提供方发送「${query}」。`, signal)
        requireRoleTool('web-search')
        return searchWeb(ctx, query, provider, signal)
      }, { when: activation => activation.agent === agent && permitted('web-search') })
  }

  if (!ownerMode) return

  register('weixin_ask_owner', 'Ask the verified Weixin owner a question before continuing this task.',
    { question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } }, ['question'], async (args, exec) => {
      const question = stringArg(args.question, 800)
      const options = Array.isArray(args.options) ? args.options.slice(0, 8).map(label => ({ label: stringArg(label, 80) })) : undefined
      const questions = ctx.get('userQuestions')
      if (!questions) throw new Error('The DSH user question service is unavailable')
      const answer = await questions.ask({ agent, signal: signalOf(exec), questions: [{ id: 'answer', question, options }] })
      return answer.answers.map(item => item.custom ?? item.selected.join(', ')).join('\n') || 'The owner did not answer in time.'
    })

  if (schedulePush && ctx.get('schedule')) {
    register('weixin_schedule_report', 'Ask the verified owner to approve a DSH task whose result will be delivered to this Weixin chat. Use kind "after" for a single run or "every" to repeat.',
      { title: { type: 'string' }, prompt: { type: 'string' }, kind: { type: 'string', enum: ['after', 'every'] }, seconds: { type: 'integer' } },
      ['title', 'prompt', 'kind', 'seconds'], async (args, exec) => {
        if (scheduledTurn()) throw new Error('A scheduled run cannot create another schedule')
        const title = stringArg(args.title, 120)
        const prompt = stringArg(args.prompt, 4000)
        const { kind, seconds } = args
        if ((kind !== 'after' && kind !== 'every') || typeof seconds !== 'number' || !Number.isSafeInteger(seconds)
          || seconds < (kind === 'every' ? 60 : 5) || seconds > 30 * 24 * 3600) {
          throw new Error('Use after/every with a valid interval in seconds (at least 5/60 seconds)')
        }
        const schedule = ctx.get('schedule')
        if (!schedule) throw new Error('The DSH schedule service is unavailable')
        const signal = signalOf(exec)
        await approve(exec, `创建 DSH 定时任务「${title}」，${kind === 'every' ? '每' : '等待'} ${seconds} 秒运行。\n任务内容：${prompt.slice(0, 450)}`, signal)
        const task = await schedule.create({
          title, prompt,
          timing: kind === 'after' ? { kind, after_seconds: seconds } : { kind, every_seconds: seconds },
          target: { kind: 'session', sessionId: agent.id },
        }, agent.id, signal)
        return `Created DSH task ${task.id}. Manage it from DSH Automations.`
      })
  }

  if (!workspace) return

  register('weixin_read_workspace_text', 'Ask the verified owner to approve reading a UTF-8 text file in the configured workspace.',
    { path: { type: 'string' } }, ['path'], async (args, exec) => {
      const path = workspaceInput(args.path)
      const signal = signalOf(exec)
      await approve(exec, `读取指定工作目录中的文件：${path}`, signal)
      const data = await readWorkspaceFile(workspace, path, TEXT_LIMIT, signal)
      return new TextDecoder('utf-8', { fatal: true }).decode(data)
    })

  register('weixin_create_workspace_text', 'Ask the verified owner to approve creating a new UTF-8 text file in the configured workspace. Existing files cannot be overwritten.',
    { path: { type: 'string' }, content: { type: 'string' } }, ['path', 'content'], async (args, exec) => {
      const path = workspaceInput(args.path)
      const text = stringArg(args.content, TEXT_LIMIT)
      const signal = signalOf(exec)
      const preview = text.slice(0, 500)
      await approve(exec, `在指定工作目录中新建 ${path}，写入 ${Buffer.byteLength(text)} 字节。\n内容预览：\n${preview}${preview.length < text.length ? '…' : ''}`, signal)
      await createWorkspaceFile(workspace, path, text, signal)
      return `Created ${path}.`
    })

  register('weixin_send_workspace_file', 'Ask the verified owner to approve sending a file from the configured workspace to their own Weixin chat.',
    { path: { type: 'string' } }, ['path'], async (args, exec) => {
      const path = workspaceInput(args.path)
      const signal = signalOf(exec)
      await approve(exec, `把指定工作目录中的 ${path} 发给扫码绑定的本人。`, signal)
      const bytes = await readWorkspaceFile(workspace, path, SEND_LIMIT, signal)
      const name = filename(basename(path))
      await sendFile({ name, bytes, mime: mimeForName(name) }, exec)
      return `Sent ${name}.`
    })

  function requireDestination(): Destination {
    const target = destination()
    if (!target) throw new Error('The current turn is no longer connected to Weixin')
    if (ownerMode && target.to !== auth.ownerId) throw new Error('The current destination is not the verified owner')
    return target
  }

  function signalOf(exec: ToolRunContext): AbortSignal {
    return AbortSignal.any([lifetime, exec.signal])
  }

  async function sendFile(attachment: Attachment, exec: ToolRunContext): Promise<void> {
    const target = requireDestination()
    const signal = signalOf(exec)
    if (await queueAttachment?.(target, attachment, signal, exec.callId)) return
    await sendAttachment(auth, target, attachment, signal)
  }

  async function approve(exec: ToolRunContext, reason: string, signal: AbortSignal): Promise<void> {
    requireDestination()
    const approval = ctx.get('approval')
    if (!approval) throw new Error('The DSH approval service is unavailable')
    const result = await approval.request({ agent, callId: exec.callId, toolName: exec.name, reason, signal })
    if (result !== 'allowed-once') throw new Error('The verified owner did not approve this action')
    signal.throwIfAborted()
  }
}

function onlineInput(value: unknown, limit: number): string {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}]/u.test(value)) throw new Error('请输入有效的查询内容。')
  const normalized = value.trim()
  if (!normalized || normalized.length > limit) throw new Error(`查询内容需为 1 到 ${limit} 个字符。`)
  return normalized
}

function stringArg(value: unknown, maxBytes: number): string {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > maxBytes) throw new Error('Invalid text argument')
  return value
}

function filename(value: unknown): string {
  const name = stringArg(value, 200)
  if (name === '.' || name === '..' || /[/\\\x00-\x1f\x7f]/u.test(name)) throw new Error('Invalid filename')
  return name
}

function workspaceInput(value: unknown): string {
  const path = stringArg(value, 500)
  if (isAbsolute(path) || /[\\:\x00-\x1f\x7f]/u.test(path) || path.split('/').some(part => !part || part === '..' || part === '.')) {
    throw new Error('Use a relative path within the configured workspace')
  }
  return path
}

function checkInside(root: string, path: string, allowRoot = false): void {
  const remainder = relative(root, path)
  if ((!remainder && !allowRoot) || remainder === '..' || remainder.startsWith(`..${sep}`) || isAbsolute(remainder)) {
    throw new Error('The file is outside the configured workspace')
  }
}

async function readWorkspaceFile(root: string, path: string, limit: number, signal: AbortSignal): Promise<Buffer> {
  const canonical = await realpath(resolve(root, path))
  checkInside(root, canonical)
  signal.throwIfAborted()
  const file = await open(canonical, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    // Recheck the opened descriptor on Linux so an intermediate symlink swap cannot redirect the read.
    const openedPath = process.platform === 'linux' ? await realpath(`/proc/self/fd/${file.fd}`) : await realpath(canonical)
    checkInside(root, openedPath)
    const entry = await file.stat()
    if (!entry.isFile() || entry.nlink !== 1 || entry.size === 0 || entry.size > limit) throw new Error('The file is not an eligible regular file or exceeds the limit')
    const buffer = Buffer.alloc(entry.size)
    let offset = 0
    while (offset < buffer.length) {
      signal.throwIfAborted()
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset)
      if (bytesRead === 0) throw new Error('The file changed during the read')
      offset += bytesRead
    }
    return buffer
  } finally {
    await file.close()
  }
}

async function createWorkspaceFile(root: string, path: string, text: string, signal: AbortSignal): Promise<void> {
  const parent = await realpath(dirname(resolve(root, path)))
  checkInside(root, parent, true)
  signal.throwIfAborted()
  const directory = process.platform === 'linux'
    ? await open(parent, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    : undefined
  try {
    const base = directory ? `/proc/self/fd/${directory.fd}` : parent
    checkInside(root, await realpath(base), true)
    const temporary = join(base, `.dsh-weixin-${randomUUID()}.tmp`)
    const handle = await open(temporary, 'wx', 0o600)
    try {
      try { await handle.writeFile(text, { signal }) }
      finally { await handle.close() }
      signal.throwIfAborted()
      checkInside(root, await realpath(base), true)
      // Install a completed file atomically and refuse to replace an existing target.
      await link(temporary, join(base, basename(path)))
    } finally {
      await unlink(temporary).catch(() => {})
    }
  } finally {
    await directory?.close()
  }
}

export function mimeForName(name: string): string {
  if (/\.png$/iu.test(name)) return 'image/png'
  if (/\.jpe?g$/iu.test(name)) return 'image/jpeg'
  if (/\.gif$/iu.test(name)) return 'image/gif'
  if (/\.webp$/iu.test(name)) return 'image/webp'
  if (/\.mp4$/iu.test(name)) return 'video/mp4'
  if (/\.silk$/iu.test(name)) return 'audio/silk'
  return 'application/octet-stream'
}
