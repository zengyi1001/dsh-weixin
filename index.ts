import { installApprovals } from './src/im/approval.js'
import type { Context } from '@deepseek-ai/cordis'
import { channelOptions, weixinPlatform, type ChannelOptions } from './src/im/platform.js'
import { importAccounts } from './src/im/migrate.js'

export const name = 'im-connector-weixin'
export const inject = ['imConnector', 'credentials', 'im']
export const Config = channelOptions

export async function apply(ctx: Context, config: ChannelOptions = {}): Promise<void> {
  const profile = ctx.get('profileContext') as { dir?: string } | undefined
  if (!profile?.dir) throw new Error('Weixin requires a DSH profile directory.')
  ctx.effect(() => ctx.imConnector.registerPlatform(weixinPlatform(profile.dir!, config)), 'imConnector.registerPlatform(weixin)')
  installApprovals(ctx)
  await importAccounts(ctx, profile.dir)
}
