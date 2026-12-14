import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { useId } from 'react'
import type {} from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { MessageHistoryLocaleKey } from './message-history-panel.js'
import { UsersPanel } from './users-panel.js'

const NS = 'weixin'
const PANEL_ID = 'weixin' as MainPanelId

interface WeixinPageInjected {
  connection: ConnectionHandle
}

type WeixinLocaleKey =
  | 'title'
  | 'usersTab'
  | 'pluginsTab'
  | MessageHistoryLocaleKey

const en: Record<WeixinLocaleKey, string> = {
  title: 'Weixin ClawBot',
  usersTab: 'Users',
  pluginsTab: 'Plugin access',
  historyTab: 'Message history',
  historyTitle: 'Message history',
  historyAll: 'All',
  historyInbound: 'Weixin to DSH',
  historyOutbound: 'DSH to Weixin',
  historyRefresh: 'Refresh',
  historyLoading: 'Loading messages…',
  historyEmpty: 'No messages recorded yet.',
  historyLoadMore: 'Load older messages',
  historyLoadError: 'Could not load message history. Try again.',
  historyDetailLoading: 'Loading message…',
  historyDetailError: 'Could not load this message.',
  historyNotRecorded: 'Content was not recorded.',
  historyChoose: 'Select a message to inspect its content and route.',
  historyBack: 'Back to messages',
  historyDirection: 'Direction',
  historySource: 'Source',
  historyPeer: 'Peer',
  historyStatus: 'Delivery',
  historyContent: 'Content',
  historyAttachments: 'Attachments',
  historyRouting: 'Routing',
  historyDecision: 'Decision',
  historyStrategy: 'Strategy',
  historyOutcome: 'Outcome',
  historyCapability: 'Capability',
  historyConversation: 'Session',
  historyRequest: 'Request ID',
  historyRelated: 'Related messages',
  historyInboundLabel: 'Weixin to DSH',
  historyOutboundLabel: 'DSH to Weixin',
  historyView: 'History view',
  historyTimeline: 'By time',
  historyByBusiness: 'By business',
  historyChooseBusiness: 'Choose a business',
  historySearchBusiness: 'Search businesses',
  historySearchHistory: 'Search this business’s history',
  historyNoBusinesses: 'No businesses available.',
  historyNoGroups: 'No message history found for this business.',
  historyGroupMessages: 'Messages in this conversation',
  historyNoBusinessMatches: 'No matching businesses.',
  historyNoMatches: 'No matching messages.',
  historyMoreGroups: 'Load more conversations',
  historyPush: 'Proactive messages',
  historyUnthreaded: 'Unthreaded',
  historyUnknownBusiness: 'Unknown business',
  historyShowMatches: 'Show matches',
  historyShowFullConversation: 'Show full conversation',
  historyShowAllMessages: 'Show all messages',
}

const zh: Record<WeixinLocaleKey, string> = {
  title: '微信 ClawBot',
  usersTab: '用户',
  pluginsTab: '插件授权',
  historyTab: '消息记录',
  historyTitle: '消息记录',
  historyAll: '全部',
  historyInbound: '微信发往 DSH',
  historyOutbound: 'DSH 发往微信',
  historyRefresh: '刷新',
  historyLoading: '正在加载消息…',
  historyEmpty: '暂无消息记录。',
  historyLoadMore: '加载更早消息',
  historyLoadError: '无法加载消息记录，请重试。',
  historyDetailLoading: '正在加载消息…',
  historyDetailError: '无法读取这条消息。',
  historyNotRecorded: '正文未记录。',
  historyChoose: '选择一条消息，查看内容和路由信息。',
  historyBack: '返回消息列表',
  historyDirection: '消息方向',
  historySource: '来源',
  historyPeer: '会话对象',
  historyStatus: '投递状态',
  historyContent: '内容',
  historyAttachments: '附件',
  historyRouting: '路由信息',
  historyDecision: '决策',
  historyStrategy: '策略',
  historyOutcome: '结果',
  historyCapability: '能力',
  historyConversation: '会话',
  historyRequest: '请求 ID',
  historyRelated: '关联消息',
  historyInboundLabel: '微信发往 DSH',
  historyOutboundLabel: 'DSH 发往微信',
  historyView: '消息记录视图',
  historyTimeline: '按时间',
  historyByBusiness: '按业务',
  historyChooseBusiness: '选择业务',
  historySearchBusiness: '搜索业务',
  historySearchHistory: '搜索此业务的消息记录',
  historyNoBusinesses: '暂无可查看的业务。',
  historyNoGroups: '此业务暂无消息记录。',
  historyGroupMessages: '此会话中的消息',
  historyNoBusinessMatches: '没有匹配的业务。',
  historyNoMatches: '没有找到匹配的消息。',
  historyMoreGroups: '加载更多会话',
  historyPush: '主动推送',
  historyUnthreaded: '未关联会话',
  historyUnknownBusiness: '归属未知',
  historyShowMatches: '查看匹配消息',
  historyShowFullConversation: '查看完整会话',
  historyShowAllMessages: '查看全部消息',
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    weixin: WeixinLocaleKey
  }
}

export const inject = ['slots', 'connection', 'locale']

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'dsh-weixin: page locale')
  const t = ctx.locale.bind(NS)
  const connection = ctx.get('connection') as ConnectionHandle

  ctx.inject(['layout'], (pageCtx) => {
    const pageSlots = pageCtx.slots
    if (pageSlots === undefined) return
    const stopMain = pageSlots.inject('main', () => pageSlots.register({
      name: 'main',
      key: PANEL_ID,
      inject: () => ({ connection }),
      locale: NS,
    }, WeixinPanel))
    const stopSidebar = pageSlots.inject('sidebar.panellist', () => pageSlots.register({
      name: 'sidebar.panellist',
      id: PANEL_ID,
      order: 40,
      label: () => t('title'),
      locale: NS,
    }, WeixinSidebarIcon))
    return () => {
      stopSidebar()
      stopMain()
    }
  })
}

function WeixinSidebarIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 3.5c-4.7 0-8.5 3.1-8.5 7 0 2.2 1.3 4.2 3.4 5.4l-.8 3.1 3.5-1.8c.8.2 1.6.3 2.4.3 4.7 0 8.5-3.1 8.5-7s-3.8-7-8.5-7Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <circle cx="9" cy="10.5" r=".9" fill="currentColor" />
      <circle cx="15" cy="10.5" r=".9" fill="currentColor" />
    </svg>
  )
}

type WeixinPageProps = PropsRuntime<'main'> & PropsLocale<typeof NS> & InjectFace<WeixinPageInjected>

function WeixinPanel({ t, connection }: WeixinPageProps) {
  const titleId = useId()

  return (
    <main className="dsh-weixin-page" aria-labelledby={titleId}>
      <style>{`
        .dsh-weixin-page {
          /* Native DSH design-platform tokens with safe fallbacks */
          --wx-bg: var(--dsw-alias-bg-base, #ffffff);
          --wx-layer-1: var(--dsw-alias-bg-layer-1, #f8fafc);
          --wx-layer-2: var(--dsw-alias-bg-layer-2, #f1f5f9);
          --wx-card: var(--dsw-alias-card-fill, #ffffff);
          --wx-hover: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.04));
          --wx-active: var(--dsw-alias-interactive-bg-active, rgba(37, 99, 235, 0.08));
          --wx-border: var(--dsw-alias-border-l2, #e2e8f0);
          --wx-border-subtle: var(--dsw-alias-border-l3, rgba(15, 23, 42, 0.08));
          --wx-ink: var(--dsw-alias-label-primary, #0f172a);
          --wx-ink-2: var(--dsw-alias-label-secondary, #475569);
          --wx-ink-3: var(--dsw-alias-label-tertiary, #64748b);
          --wx-brand: var(--dsw-alias-brand-primary, #2563eb);
          --wx-btn-primary: var(--dsw-alias-button-primary-fill, #2563eb);
          --wx-btn-primary-hover: var(--dsw-alias-button-primary-hover, #1d4ed8);
          --wx-on-primary: var(--dsw-alias-label-on-color, #ffffff);
          --wx-green: #059669;
          --wx-amber: var(--dsw-alias-state-warn-primary, #d97706);
          --wx-danger: var(--dsw-alias-state-error-primary, #dc2626);

          height: 100%;
          display: flex;
          flex-direction: column;
          overflow: hidden;
          color: var(--wx-ink);
          background: var(--wx-bg);
          font-family: inherit;
          -webkit-font-smoothing: antialiased;
        }
        .dsh-weixin-page * { box-sizing: border-box; }
        .dsh-weixin-sr-only {
          position: absolute;
          width: 1px;
          height: 1px;
          overflow: hidden;
          clip: rect(0, 0, 0, 0);
          white-space: nowrap;
        }
        .dsh-weixin-button {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
          min-height: 32px;
          padding: 0 12px;
          border-radius: 8px;
          border: 0.5px solid var(--wx-border);
          background: var(--wx-card);
          color: var(--wx-ink);
          font: inherit;
          font-size: 13px;
          font-weight: 500;
          cursor: pointer;
          transition: background 150ms ease, border-color 150ms ease, color 150ms ease, opacity 150ms ease;
        }
        .dsh-weixin-button:hover:not(:disabled) {
          background: var(--wx-hover);
          border-color: var(--wx-border);
        }
        .dsh-weixin-button:focus-visible {
          outline: 2px solid var(--wx-brand);
          outline-offset: 2px;
        }
        .dsh-weixin-button:disabled { opacity: 0.45; cursor: not-allowed; }
        .dsh-weixin-button-primary {
          background: var(--wx-btn-primary);
          border-color: transparent;
          color: var(--wx-on-primary);
        }
        .dsh-weixin-button-primary:hover:not(:disabled) {
          background: var(--wx-btn-primary-hover);
          color: var(--wx-on-primary);
        }
        .dsh-weixin-button-ghost {
          background: transparent;
          border-color: transparent;
          color: var(--wx-ink-2);
        }
        .dsh-weixin-button-ghost:hover:not(:disabled) {
          background: var(--wx-hover);
          color: var(--wx-ink);
        }
        .dsh-weixin-button-danger {
          background: transparent;
          border-color: transparent;
          color: var(--wx-danger);
        }
        .dsh-weixin-button-danger:hover:not(:disabled) {
          background: color-mix(in srgb, var(--wx-danger) 10%, transparent);
          color: var(--wx-danger);
        }
        .dsh-weixin-button-sm { min-height: 28px; padding: 0 10px; font-size: 12.5px; border-radius: 7px; }
        @media (prefers-reduced-motion: reduce) {
          .dsh-weixin-page *, .dsh-weixin-page *::before, .dsh-weixin-page *::after {
            transition-duration: 0.01ms !important;
          }
        }
      `}</style>
      <h1 id={titleId} className="dsh-weixin-sr-only">{t('title')}</h1>
      <UsersPanel connection={connection} t={t} />
    </main>
  )
}
