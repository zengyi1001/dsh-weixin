/** Native Satori media handling for the Weixin iLink adapter. */
import { type Element } from '@deepseek-ai/satori-element';
import { type Mode, type PrepareContext, type ResourceRef } from '@deepseek-ai/cordis-plugin-im-core';
import type { Auth, InboundMessage } from '../ilink.js';
export type WeixinMediaNode = string | {
    ref: ResourceRef;
};
export type WeixinMediaDraft = {
    text: string;
} | {
    ref: ResourceRef;
};
export type WeixinMediaPayload = {
    type: 'text';
    text: string;
} | {
    type: 'media';
    key: string;
    kind: ResourceRef['kind'];
    name: string;
    mime: string;
};
export interface MediaTypes {
    node: WeixinMediaNode;
    draft: WeixinMediaDraft;
    payload: WeixinMediaPayload;
}
export declare const weixinMediaMode: Mode<MediaTypes>;
/** Prepare a media resource using DSH's bounded fetch bridge, then stage its bytes for sendPayload. */
export declare function uploadWeixinMedia(auth: Auth, ownerId: string, ref: ResourceRef, scope: string, ctx: PrepareContext): Promise<{
    key: string;
    expiresAt: number;
    extra: {
        name: string;
        mime: string;
    };
}>;
/** Send a resolved media payload; media bytes are staged only by uploadWeixinMedia. */
export declare function sendWeixinMediaPayload(auth: Auth, ownerId: string, target: {
    to: string;
    contextToken?: string;
    clientId?: string;
    runId?: string;
}, payload: WeixinMediaPayload, signal: AbortSignal, authorizeSend?: () => void): Promise<string>;
/** Create a bot-scoped inbound media receiver with bounded quote reuse and CDN timeouts. */
export declare function createMediaReceiver(options?: {
    timeoutMs?: number;
    idleTimeoutMs?: number;
}): (message: InboundMessage, signal: AbortSignal) => Promise<Element[]>;
/** Download inbound iLink media and return native Satori media elements using inline data URLs. */
export declare function inboundMediaElements(message: InboundMessage, signal: AbortSignal): Promise<Element[]>;
