import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ImBot, ImConnectorPlatform, ImProvisionSession } from '@deepseek-ai/dsh-im-connector'
import z from '@deepseek-ai/schemastery'
import { bind, type Auth, type Transport } from '../ilink.js'
import Adapter, { DEFAULT_DEBOUNCE_MS, type WeixinConfig } from './adapter.js'
import { PinVerification } from './verification.js'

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

async function verify(session: ImProvisionSession, signal: AbortSignal, pins: PinVerification | undefined, url: string, retry: boolean) {
  const message = '输入手机微信显示的数字'
  signal.throwIfAborted()
  const value = await session.prompt({ kind: 'secret', message, signal }).catch(async (err: unknown) => {
    signal.throwIfAborted()
    // Only the rc.1 bot page's unsupported prompt needs a local fallback.
    if (!(err instanceof Error) || err.name !== 'PromptRefused' || !('code' in err) || err.code !== 'prompt')
      throw err
    if (!pins) throw err
    return pins.ask(signal, notice => session.notify(notice), url, retry)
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
}

export const channelOptions = z.object({
  attachmentDebounceMs: z.natural().min(1).max(60000),
  voiceDebounceMs: z.natural().min(1).max(60000),
  maxDebounceMs: z.natural().min(1).max(60000),
  debounceMs: z.natural().max(60000),
  mediaTimeoutMs: z.natural().max(3600000),
  mediaIdleTimeoutMs: z.natural().max(3600000),
})

export function weixinPlatform(
  profile: string,
  defaults: ChannelOptions = {},
  http?: Transport,
  pinVerification?: PinVerification,
): ImConnectorPlatform<ChannelOptions> {
  return {
    id: 'weixin',
    options: channelOptions,
    adapter: Adapter,
    satoriId: (id) => 'weixin:' + id,
    async provision(session) {
      let qrUrl = ''
      let verificationCount = 0
      return registration(
        await bind(
          {
            http,
            async showQr(url) {
              qrUrl = url
              verificationCount = 0
              session.notify({ message: '请使用微信扫码绑定。', url })
            },
            scanned() {},
            verify: signal => verify(session, signal, pinVerification, qrUrl, verificationCount++ > 0),
          },
          session.signal,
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
