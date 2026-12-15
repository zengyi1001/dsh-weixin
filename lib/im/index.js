import { channelOptions, weixinPlatform } from './src/im/platform.js';
import { importAccounts } from './src/im/migrate.js';
import { PinVerification } from './src/im/verification.js';
export const name = 'im-connector-weixin';
export const inject = ['imConnector', 'credentials', 'im', 'http'];
export const Config = channelOptions;
export async function apply(ctx, config = {}) {
    const profile = ctx.get('profileContext');
    if (!profile?.dir)
        throw new Error('Weixin requires a DSH profile directory.');
    const pinVerification = new PinVerification();
    ctx.effect(() => () => pinVerification.close(), 'dsh-weixin: clear PIN challenges');
    ctx.inject(['connection'], scope => {
        const connection = scope.connection;
        connection.fetch.register({
            path: '/api/dsh-weixin/verify', methods: ['POST'], requestBody: 'buffered',
            fetch: request => respondVerify(request, pinVerification),
        });
    });
    ctx.effect(() => ctx.imConnector.registerPlatform(weixinPlatform(profile.dir, config, (url, init) => ctx.http(url, init), pinVerification)), 'imConnector.registerPlatform(weixin)');
    await importAccounts(ctx, profile.dir);
}
async function respondVerify(request, pins) {
    const headers = { 'Cache-Control': 'no-store' };
    let incoming;
    try {
        incoming = await request.json();
    }
    catch {
        return new Response(null, { status: 400, headers });
    }
    if (incoming?.type !== 'client-request' || typeof incoming.rpcId !== 'string' || incoming.rpcId.length > 128 ||
        incoming.method !== 'dsh-weixin/verify')
        return new Response(null, { status: 400, headers });
    const payload = incoming.payload;
    const result = { ok: pins.submit(payload?.id, payload?.code) };
    return Response.json({ type: 'server-response', rpcId: incoming.rpcId, result: { ok: true, value: result } }, { headers });
}
