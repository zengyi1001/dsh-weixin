import type {} from '@deepseek-ai/cordis-plugin-http'
import type { Context } from '@deepseek-ai/cordis'
import { channelOptions, weixinPlatform, type ChannelOptions } from './src/im/platform.js'
import { importAccounts } from './src/im/migrate.js'
import { PinVerification } from './src/im/verification.js'

interface FetchConnection {
  fetch: {
    register(route: {
      path: string
      methods: readonly ['POST']
      requestBody: 'buffered'
      fetch(request: Request): Promise<Response>
    }): void
  }
}

interface VerifyRequest {
  type: 'client-request'
  rpcId: string
  method: string
  payload: unknown
}

export const name = 'im-connector-weixin'
export const inject = ['imConnector', 'credentials', 'im', 'http']
export const Config = channelOptions

export async function apply(ctx: Context, config: ChannelOptions = {}): Promise<void> {
  const profile = ctx.get('profileContext') as { dir?: string } | undefined
  if (!profile?.dir) throw new Error('Weixin requires a DSH profile directory.')
  const pinVerification = new PinVerification()
  ctx.effect(() => () => pinVerification.close(), 'dsh-weixin: clear PIN challenges')
  ctx.inject(['connection'], scope => {
    const connection = (scope as Context & { connection: FetchConnection }).connection
    connection.fetch.register({
      path: '/api/dsh-weixin/verify', methods: ['POST'], requestBody: 'buffered',
      fetch: request => respondVerify(request, pinVerification),
    })
  })
  ctx.effect(
    () =>
      ctx.imConnector.registerPlatform(
        weixinPlatform(profile.dir!, config, (url, init) => ctx.http(url, init), pinVerification),
      ),
    'imConnector.registerPlatform(weixin)',
  )
  await importAccounts(ctx, profile.dir)
}

async function respondVerify(request: Request, pins: PinVerification): Promise<Response> {
  const headers = { 'Cache-Control': 'no-store' }
  let incoming: Partial<VerifyRequest> | null
  try { incoming = await request.json() as typeof incoming }
  catch { return new Response(null, { status: 400, headers }) }
  if (incoming?.type !== 'client-request' || typeof incoming.rpcId !== 'string' || incoming.rpcId.length > 128 ||
    incoming.method !== 'dsh-weixin/verify') return new Response(null, { status: 400, headers })
  const payload = incoming.payload as { id?: unknown; code?: unknown } | null
  const result = { ok: pins.submit(payload?.id, payload?.code) }
  return Response.json({ type: 'server-response', rpcId: incoming.rpcId, result: { ok: true, value: result } }, { headers })
}
