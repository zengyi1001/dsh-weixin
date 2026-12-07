export type ChannelPermission = 'send.text' | 'send.file' | 'inbound.explicit' | 'inbound.auto' | 'interaction.reply';
export interface ChannelAccessView {
    ready: boolean;
    smartRouting: boolean;
    requests: Array<{
        id: string;
        consumer: string;
        source: string;
        target?: string;
        description?: string;
        status: 'pending' | 'approved' | 'denied' | 'revoked';
        permissions: ChannelPermission[];
    }>;
}
