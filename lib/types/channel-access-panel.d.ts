import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client';
export declare function ChannelAccessPanel({ connection, accountId, onDirtyChange }: {
    connection: ConnectionHandle;
    accountId: string;
    onDirtyChange?: (dirty: boolean) => void;
}): import("react").JSX.Element;
