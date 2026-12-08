import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
export type MessageHistoryLocaleKey = 'historyTab' | 'historyTitle' | 'historyAll' | 'historyInbound' | 'historyOutbound' | 'historyRefresh' | 'historyLoading' | 'historyEmpty' | 'historyLoadMore' | 'historyLoadError' | 'historyDetailLoading' | 'historyDetailError' | 'historyNotRecorded' | 'historyChoose' | 'historyBack' | 'historyDirection' | 'historySource' | 'historyPeer' | 'historyStatus' | 'historyContent' | 'historyAttachments' | 'historyRouting' | 'historyDecision' | 'historyStrategy' | 'historyOutcome' | 'historyCapability' | 'historyConversation' | 'historyRequest' | 'historyRelated' | 'historyInboundLabel' | 'historyOutboundLabel';
type HistoryT = PropsLocale<'weixin'>['t'];
interface Props {
    connection: ConnectionHandle;
    t: HistoryT;
}
/** A compact, timestamped message stream with a route and content inspector. */
export declare function MessageHistoryPanel({ connection, t }: Props): import("react").JSX.Element;
export {};
