import { installApprovals } from './src/im/approval.js';
import { channelOptions, weixinPlatform } from './src/im/platform.js';
import { importAccounts } from './src/im/migrate.js';
export const name = 'im-connector-weixin';
export const inject = ['imConnector', 'credentials', 'im'];
export const Config = channelOptions;
export async function apply(ctx, config = {}) {
    const profile = ctx.get('profileContext');
    if (!profile?.dir)
        throw new Error('Weixin requires a DSH profile directory.');
    ctx.effect(() => ctx.imConnector.registerPlatform(weixinPlatform(profile.dir, config)), 'imConnector.registerPlatform(weixin)');
    installApprovals(ctx);
    await importAccounts(ctx, profile.dir);
}
