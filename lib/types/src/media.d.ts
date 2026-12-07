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
}
export declare function downloadItem(item: InboundMessageItem, signal: AbortSignal, budget?: number): Promise<DownloadedItem>;
export declare function sendAttachment(auth: Auth, target: AttachmentTarget, attachment: Attachment, signal: AbortSignal, authorizeSend?: () => void): Promise<void>;
