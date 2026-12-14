export type ChannelPermission = 'send.text' | 'send.file' | 'inbound.explicit' | 'inbound.auto' | 'interaction.reply';
export interface ChannelModeSettings {
    mode: 'normal' | 'exclusive';
    bindingId: string;
    revision: number;
    inboundPlugins: string[];
    pushRestricted: boolean;
    pushPlugins: string[];
}
export interface ChannelModeUpdate extends Omit<ChannelModeSettings, 'revision'> {
    expectedRevision: number;
    exclusiveRequestId?: string;
}
export interface ChannelAccessView {
    ready: boolean;
    smartRouting: boolean;
    exclusive?: {
        consumer: string;
        requestId: string;
        ready: boolean;
    };
    settings?: ChannelModeSettings;
    plugins?: Array<{
        id: string;
        title: string;
        inbound: boolean;
        push: boolean;
    }>;
    routing?: {
        source: 'built-in';
        decisionMode: 'exclusive' | 'clawbot';
        recent: Array<{
            at: number;
            decision: string;
            strategy: string;
            outcome: string;
            capability?: string;
            replied: boolean;
        }>;
    };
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
