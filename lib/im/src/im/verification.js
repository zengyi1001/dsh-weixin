import { randomBytes } from 'node:crypto';
const CHALLENGE_TIMEOUT_MS = 120_000;
/** In-memory, single-use PIN challenges for desktop clients that cannot answer connector prompts. */
export class PinVerification {
    challenges = new Map();
    /** Reject and remove every pending challenge when the owning plugin unloads. */
    close() {
        for (const challenge of [...this.challenges.values()])
            challenge.reject(new Error('微信验证已取消。'));
    }
    ask(signal, notify, url, retry) {
        signal.throwIfAborted();
        const id = randomBytes(16).toString('hex');
        const challengeCode = `wx-pin-${id}${retry ? '-retry' : ''}`;
        return new Promise((resolve, reject) => {
            let settled = false;
            const finish = (error, code) => {
                if (settled)
                    return;
                settled = true;
                const challenge = this.challenges.get(id);
                if (challenge) {
                    clearTimeout(challenge.timer);
                    signal.removeEventListener('abort', challenge.onAbort);
                    this.challenges.delete(id);
                }
                if (error)
                    reject(error);
                else
                    resolve(code);
            };
            const onAbort = () => finish(signal.reason instanceof Error ? signal.reason : new Error('微信验证已取消。'));
            const timer = setTimeout(() => finish(new Error('微信验证输入超时，请重新扫码。')), CHALLENGE_TIMEOUT_MS);
            this.challenges.set(id, { resolve: code => finish(undefined, code), reject: error => finish(error), signal, onAbort, timer });
            signal.addEventListener('abort', onAbort, { once: true });
            if (signal.aborted)
                onAbort();
            if (!settled) {
                try {
                    notify({ url, code: challengeCode, message: '输入手机微信显示的数字' });
                }
                catch (error) {
                    finish(error instanceof Error ? error : new Error('无法显示微信验证提示。'));
                }
            }
        });
    }
    /** Resolve one live challenge once; malformed codes and stale ids leave it pending. */
    submit(id, code) {
        if (typeof id !== 'string' || !/^[a-f0-9]{32}$/u.test(id) || typeof code !== 'string' || !/^\d{6}$/u.test(code))
            return false;
        const challenge = this.challenges.get(id);
        if (!challenge || challenge.signal.aborted)
            return false;
        challenge.resolve(code);
        return true;
    }
}
