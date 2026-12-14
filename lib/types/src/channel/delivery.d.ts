import type { Auth } from '../ilink.js';
import { type AttachmentTarget } from '../media.js';
import type { DeliveryReceipt } from './contract.js';
import type { SqliteChannelStore } from './store.js';
export declare class ChannelError extends Error {
    readonly code: string;
    constructor(code: string, message: string);
}
export interface DeliveryContent {
    text?: string;
    file?: {
        name: string;
        bytes: Uint8Array;
    };
}
interface DeliveryInput {
    auth: Auth;
    bindingEpoch: string;
    consumerId: string;
    peerId: string;
    key: string;
    content: DeliveryContent;
    source?: string;
    businessId?: string;
    requestId?: string;
    retryIfUnsent?: boolean;
    signal: AbortSignal;
    authorize(): void;
    destination(): Promise<AttachmentTarget | undefined>;
}
export declare function deliveryFileNameValid(name: string): boolean;
export declare class DeliveryQueue {
    private readonly store;
    private next;
    private readonly running;
    private bytes;
    constructor(store: SqliteChannelStore);
    submit(input: DeliveryInput): DeliveryReceipt;
    completed(id: string): Promise<DeliveryReceipt | undefined>;
    settle(): Promise<void>;
    private send;
}
export {};
