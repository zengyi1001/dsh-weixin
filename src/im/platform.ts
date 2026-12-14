import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ImBot, ImConnectorPlatform, ImProvisionSession } from '@deepseek-ai/dsh-im-connector'
import z from '@deepseek-ai/schemastery'
import { bind, type Auth, type Transport } from '../ilink.js'
import Adapter, { DEFAULT_DEBOUNCE_MS, type WeixinConfig } from './adapter.js'

export function registration(auth: Auth & { cursor?: string }) {
  if (!auth.botId?.trim() || !auth.ownerId?.trim() || !auth.token?.trim()) {
    throw new Error('微信未返回完整的机器人和用户信息，请重新扫码。')
  }
  const { token, botId, ownerId, baseUrl, cursor } = auth
  return { appId: botId, owner: ownerId, secret: JSON.stringify({ token, botId, ownerId, baseUrl, cursor }) }
}

function credentials(bot: ImBot, secret: string): Auth & { botId: string; ownerId: string; cursor?: string } {
  try {
    const auth = JSON.parse(secret)
    if (
      bot.owner &&
      auth.ownerId === bot.owner &&
      auth.botId === bot.appId &&
      typeof auth.token === 'string' &&
      auth.token.trim()
    )
      return auth
  } catch {
    /* Never include secret material in a parse failure. */
  }
  throw new Error('微信凭据与机器人不匹配，请通过扫码添加微信。')
}

async function verify(session: ImProvisionSession, signal: AbortSignal) {
  const message = '输入手机微信显示的数字'
  signal.throwIfAborted()
  const value = await session.prompt({ kind: 'secret', message, signal }).catch(async (err: unknown) => {
    signal.throwIfAborted()
    // Only the rc.1 bot page's unsupported prompt needs a local fallback.
    if (!(err instanceof Error) || err.name !== 'PromptRefused' || !('code' in err) || err.code !== 'prompt')
      throw err
    if (process.platform !== 'darwin')
      throw new Error('当前 DSH 机器人页面不支持输入微信验证数字，请使用支持交互验证的客户端。')
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    const script =
      'text returned of (display dialog "输入手机微信显示的数字" with title "微信绑定" default answer "" with hidden answer buttons {"取消", "确认"} default button "确认" cancel button "取消")'
    return (
      await promisify(execFile)('/usr/bin/osascript', ['-e', script], { signal }).catch(() => {
        signal.throwIfAborted()
        throw new Error('微信验证已取消或无法打开系统弹窗。')
      })
    ).stdout.trim()
  })
  signal.throwIfAborted()
  if (!/^\d{6}$/u.test(value)) throw new Error('请输入六位数字。')
  return value
}

export interface ChannelOptions {
  attachmentDebounceMs?: number
  voiceDebounceMs?: number
  maxDebounceMs?: number
  debounceMs?: number
  mediaTimeoutMs?: number
  mediaIdleTimeoutMs?: number
  verifyPin?: boolean
}

export const channelOptions = z.object({
  attachmentDebounceMs: z.natural().min(1).max(60000),
  voiceDebounceMs: z.natural().min(1).max(60000),
  maxDebounceMs: z.natural().min(1).max(60000),
  debounceMs: z.natural().max(60000),
  mediaTimeoutMs: z.natural().max(3600000),
  mediaIdleTimeoutMs: z.natural().max(3600000),
  verifyPin: z.boolean(),
})

export function weixinPlatform(
  profile: string,
  defaults: ChannelOptions = {},
  http?: Transport,
): ImConnectorPlatform<ChannelOptions> {
  return {
    id: 'weixin',
    options: channelOptions,
    adapter: Adapter,
    satoriId: (id) => 'weixin:' + id,
    async provision(session) {
      return registration(
        await bind(
          {
            http,
            async showQr(url) {
              session.notify({ message: '请使用微信扫码绑定。', url })
            },
            scanned() {},
            verify: (signal) => verify(session, signal),
          },
          session.signal,
          session.options?.verifyPin ?? defaults.verifyPin ?? false,
        ),
      )
    },
    adapterConfig(bot, options, secret): WeixinConfig {
      const auth = credentials(bot, secret)
      const settings = {
        ...defaults,
        ...bot.options,
        ...Object.fromEntries(Object.entries(options ?? {}).filter(([, v]) => v !== undefined)),
      }
      const dir = join(profile, 'dsh-weixin', 'im')
      const file = join(dir, encodeURIComponent(bot.id) + '.cursor')
      let replies: [string, string][] = []
      try {
        replies = JSON.parse(readFileSync(file + '.replies', 'utf8'))
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      }
      let cursor = auth.cursor
      try {
        cursor = readFileSync(file, 'utf8')
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      }
      return {
        ...auth,
        http,
        cursor,
        replies,
        resourceDir: file + '.media',
        journalPath: file + '.sqlite',
        attachmentDebounceMs: settings.attachmentDebounceMs,
        voiceDebounceMs: settings.voiceDebounceMs,
        maxDebounceMs: settings.maxDebounceMs,
        debounceMs: Number(settings.debounceMs ?? DEFAULT_DEBOUNCE_MS),
        mediaDownload: {
          timeoutMs: Number(settings.mediaTimeoutMs ?? 0),
          idleTimeoutMs: Number(settings.mediaIdleTimeoutMs ?? 30000),
        },
      }
    },
    async check(bot, _, secret) {
      credentials(bot, secret)
      return { kind: 'unknown', error: '已核对绑定信息。请通过微信私聊验证收发。' }
    },
  }
}
