import { Context } from '@deepseek-ai/cordis'
import ScheduleService, { type Config as NativeConfig } from '@deepseek-ai/dsh-schedule'
import type {} from 'dsh-weixin/channel'
import { applyScheduleWeixin } from './src/plugin.js'

export const name = 'dsh-schedule'
export const inject = ScheduleService.inject
export const Config: typeof ScheduleService.Config = ScheduleService.Config

export function apply(ctx: Context, config: NativeConfig): void {
  // This package replaces the stock schedule root row. Mount its exact pinned
  // native implementation in this same fiber, then add the optional bridge.
  ctx.plugin(ScheduleService, config)
  ctx.inject(['schedule', 'weixinChannel'], bridge)
}

function bridge(ctx: Context): void {
  if (!ctx.get('weixinChannel')) return
  applyScheduleWeixin(ctx)
}
