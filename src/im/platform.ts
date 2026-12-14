import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { ImBot, ImConnectorPlatform, ImProvisionSession } from '@deepseek-ai/dsh-im-connector'
import z from '@deepseek-ai/schemastery'
import { bind, type Auth } from '../ilink.js'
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
  let value: string
  try {
    value = await session.prompt({ kind: 'secret', message, signal })
  } catch (err) {
    // The rc.1 bots page rejects interactive prompts. Keep verification local to the Mac.
    if (process.platform !== 'darwin' || (err as Error)?.name !== 'PromptRefused') throw err
    signal.throwIfAborted()
    const script =
      'text returned of (display dialog "输入手机微信显示的数字" with title "微信绑定" default answer "" with hidden answer buttons {"取消", "确认"} default button "确认" cancel button "取消")'
    value = (
      await promisify(execFile)('/usr/bin/osascript', ['-e', script], { signal }).catch(() => {
        throw new Error('微信验证已取消。')
      })
    ).stdout.trim()
  }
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
  errorNotices?: boolean
  replyProgressMessages?: boolean
}

export const channelOptions = z.object({
  attachmentDebounceMs: z.natural().min(1).max(60000),
  voiceDebounceMs: z.natural().min(1).max(60000),
  maxDebounceMs: z.natural().min(1).max(60000),
  debounceMs: z.natural().max(60000),
  mediaTimeoutMs: z.natural().max(3600000),
  mediaIdleTimeoutMs: z.natural().max(3600000),
  verifyPin: z.boolean(),
  errorNotices: z.boolean(),
  replyProgressMessages: z.boolean(),
})

export function weixinPlatform(
  profile: string,
  defaults: ChannelOptions = {},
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
        cursor,
        replies,
        resourceDir: file + '.media',
        journalPath: file + '.sqlite',
        progress: settings.replyProgressMessages !== false,
        errorNotices: settings.errorNotices === true,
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
