import { type Auth, type InboundMessageItem } from './ilink.js';
export interface DownloadedItem {
    bytes: Buffer;
    name: string;
    mime: string;
}
export interface Attachment {
    bytes: Buffer;
    name: string;
    mime: string;
}
export interface AttachmentTarget {
    to: string;
    contextToken?: string;
    clientId?: string;
    runId?: string;
}
export interface MediaDownloadTimeouts {
    timeoutMs?: number;
    idleTimeoutMs?: number;
}
export declare function downloadItem(item: InboundMessageItem, signal: AbortSignal, budget?: number, timeouts?: MediaDownloadTimeouts): Promise<DownloadedItem>;
export declare function sendAttachment(auth: Auth, target: AttachmentTarget, attachment: Attachment, signal: AbortSignal, authorizeSend?: () => void): Promise<string>;
