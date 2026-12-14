import type { Http } from '@deepseek-ai/cordis-plugin-http';
export type Transport = (url: URL, options: Http.RequestConfig) => Promise<Response>;
export interface Auth {
    http?: Transport;
    token: string;
    botId?: string;
    ownerId?: string;
    baseUrl?: string;
}
export interface InboundMessageItem {
    type?: number;
    msg_id?: string;
    ref_msg?: {
        title?: string;
        message_item?: InboundMessageItem;
        svr_id?: string;
        partial_text?: {
            start: string;
            end: string;
            startindex: number;
            endindex: number;
            quotemd5?: string;
        };
    };
    text_item?: {
        text?: string;
    };
    image_item?: {
        aeskey?: string;
        media?: MediaRef;
    };
    voice_item?: {
        encode_type?: number;
        text?: string;
        sample_rate?: number;
        playtime?: number;
        media?: MediaRef;
    };
    file_item?: {
        file_name?: string;
        len?: string;
        media?: MediaRef;
    };
    video_item?: {
        video_size?: number;
        play_length?: number;
        media?: MediaRef;
    };
}
interface MediaRef {
    encrypt_query_param?: string;
    aes_key?: string;
    full_url?: string;
}
export interface InboundMessage {
    from_user_id?: string;
    group_id?: string;
    context_token?: string;
    message_id?: string | number;
    client_id?: string;
    create_time_ms?: number;
    message_type?: number;
    item_list?: InboundMessageItem[];
}
interface Updates {
    get_updates_buf?: string;
    msgs?: InboundMessage[];
    longpolling_timeout_ms?: number;
}
interface BindingCallbacks {
    http?: Transport;
    showQr(content: string): Promise<void>;
    scanned(): void;
    verify(signal: AbortSignal): Promise<string>;
}
export declare class ExpiredCredentialError extends Error {
}
export declare function bind(callbacks: BindingCallbacks, signal: AbortSignal, verifyPin?: boolean): Promise<Auth>;
export declare function notifyLifecycle(auth: Auth, running: boolean, signal: AbortSignal): Promise<void>;
export declare function mediaRpc<T>(auth: Auth, endpoint: string, payload: object, signal: AbortSignal): Promise<T>;
export declare function getUpdates(auth: Auth, cursor: string, timeout: number, signal: AbortSignal): Promise<Updates>;
export declare function typingTicket(auth: Auth, to: string, contextToken: string, signal: AbortSignal): Promise<string | undefined>;
export declare function sendTyping(auth: Auth, to: string, ticket: string, active: boolean, signal: AbortSignal): Promise<void>;
export declare function sendText(auth: Auth, to: string, text: string, contextToken: string | undefined, signal: AbortSignal, options?: {
    clientId?: string;
}): Promise<string>;
export {};
