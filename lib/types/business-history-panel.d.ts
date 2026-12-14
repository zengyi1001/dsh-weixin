import { type ReactNode } from 'react';
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { MessageHistoryEntry, MessageHistoryPage } from './channel/message-history.js';
type HistoryT = PropsLocale<'weixin'>['t'];
type RenderMessage = (message: MessageHistoryEntry) => ReactNode;
export declare function BusinessHistoryPanel({ connection, accountId, t, renderMessage, formatTime }: {
    connection: ConnectionHandle;
    accountId?: string;
    t: HistoryT;
    renderMessage: RenderMessage;
    formatTime: (at: number) => string;
}): import("react").JSX.Element;
export declare function isMessageHistoryEntry(value: unknown): value is MessageHistoryEntry;
export declare function isMessageHistoryPage(value: unknown): value is MessageHistoryPage;
export {};
