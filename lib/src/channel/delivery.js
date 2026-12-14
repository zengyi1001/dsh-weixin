import { createHash, randomUUID } from 'node:crypto';
import { sendText } from '../ilink.js';
import { sendAttachment } from '../media.js';
import { mimeForName } from '../tools.js';
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_QUEUE_BYTES = 32 * 1024 * 1024;
const MAX_QUEUE_ITEMS = 32;
export class ChannelError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}
export function deliveryFileNameValid(name) {
    return Boolean(name.trim()) && name !== '.' && name !== '..' && name.length <= 200 && !/[/\\\x00-\x1f\x7f]/u.test(name);
}
export class DeliveryQueue {
    store;
    next = Promise.resolve();
    running = new Map();
    bytes = 0;
    constructor(store) {
        this.store = store;
    }
    submit(input) {
        input.signal.throwIfAborted();
        input.authorize();
        if (typeof input.key !== 'string' || !input.key.trim() || input.key.length > 128) {
            throw new ChannelError('invalid_key', '发送请求缺少有效的幂等键。');
        }
        const chars = Array.from(input.content.text?.trim() ?? '');
        if (chars.length > 6000)
            throw new ChannelError('invalid_text', '文字不得超过 6000 字符。');
        const file = input.content.file;
        if (file && (typeof file.name !== 'string' || !deliveryFileNameValid(file.name) || !(file.bytes instanceof Uint8Array)
            || file.bytes.byteLength === 0 || file.bytes.byteLength > MAX_FILE_BYTES)) {
            throw new ChannelError('invalid_file', '文件无效或超过 16 MiB。');
        }
        if (chars.length === 0 && !file)
            throw new ChannelError('empty_message', '请填写文字或选择一个文件。');
        const parts = [];
        for (let offset = 0; offset < chars.length; offset += 2000)
            parts.push(chars.slice(offset, offset + 2000).join(''));
        const hash = createHash('sha256').update(JSON.stringify([parts, file?.name]));
        if (file) {
            const bytes = Buffer.from(file.bytes);
            hash.update(bytes);
            parts.push({ name: file.name, mime: mimeForName(file.name), bytes });
        }
        const size = Buffer.byteLength(chars.join('')) + (file?.bytes.byteLength ?? 0);
        if (this.running.size >= MAX_QUEUE_ITEMS || this.bytes + size > MAX_QUEUE_BYTES) {
            throw new ChannelError('queue_full', '微信发送队列已满，请稍后再试。');
        }
        const result = this.store.createOutbound({
            deliveryId: randomUUID(), bindingEpoch: input.bindingEpoch, consumerId: input.consumerId,
            peerId: input.peerId, idempotencyKey: input.key, contentHash: hash.digest('hex'), partCount: parts.length,
        });
        if (result.kind === 'conflict')
            throw new ChannelError('idempotency_conflict', '同一发送幂等键对应了不同内容。');
        const id = result.receipt.deliveryId;
        this.store.recordMessage({ id, bindingEpoch: input.bindingEpoch, peerId: input.peerId,
            direction: 'outbound', source: input.source ?? '微信 ClawBot', businessId: input.businessId ?? input.consumerId, status: result.receipt.status,
            text: chars.join(''), attachments: file ? [file.name] : [], requestId: input.requestId });
        if (result.kind === 'existing' && (!input.retryIfUnsent || this.running.has(id) || !this.store.retryUnsentOutbound(id))) {
            return result.receipt;
        }
        this.bytes += size;
        const sending = this.next.then(() => this.send(id, input, parts)).finally(() => {
            this.bytes -= size;
            this.running.delete(id);
        });
        this.running.set(id, sending);
        this.next = sending.catch(() => { });
        return { ...result.receipt, status: 'queued' };
    }
    async completed(id) {
        await this.running.get(id);
        return this.store.getOutbound(id);
    }
    async settle() {
        await this.next;
    }
    async send(id, input, parts) {
        let sent = 0;
        for (const [index, part] of parts.entries()) {
            let target;
            try {
                input.signal.throwIfAborted();
                input.authorize();
                target = await input.destination();
                input.signal.throwIfAborted();
                input.authorize();
            }
            catch {
                target = undefined;
            }
            if (!target) {
                this.store.updateOutboundPart(id, index, 'blocked');
                this.store.setOutboundStatus(id, sent > 0 ? 'partial' : 'blocked');
                return;
            }
            this.store.setOutboundStatus(id, 'in_flight');
            this.store.updateOutboundPart(id, index, 'in_flight');
            try {
                if (typeof part === 'string')
                    await sendText(input.auth, target.to, part, target.contextToken, input.signal);
                else
                    await sendAttachment(input.auth, target, part, input.signal, input.authorize);
            }
            catch (error) {
                if (error instanceof ChannelError) {
                    this.store.updateOutboundPart(id, index, 'blocked');
                    this.store.setOutboundStatus(id, sent > 0 ? 'partial' : 'blocked');
                    return;
                }
                this.store.updateOutboundPart(id, index, 'unknown');
                this.store.setOutboundStatus(id, sent > 0 ? 'partial' : 'unknown');
                return;
            }
            this.store.updateOutboundPart(id, index, 'accepted');
            sent++;
        }
        this.store.setOutboundStatus(id, 'accepted');
    }
}
