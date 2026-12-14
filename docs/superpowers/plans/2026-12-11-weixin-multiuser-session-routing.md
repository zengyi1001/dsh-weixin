# DSH 微信多用户管理与会话路由策略实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 `dsh-weixin` 从单账号 + 普通/独占二元模式升级为多微信用户扫码管理、移除独占模式、按用户独立配置的 4 级确定性排队路由（支持显式准入推入指定已有 DSH 会话）与双重门控主动推送。

**Architecture:** 新增 `src/accounts/` 模块（类型定义、SQLite 账号配置存储、4 级会话路由器、多账号长轮询与推送管理器），复用现有 `SqliteChannelStore` 与 `DeliveryQueue`；`src/plugin.ts` 接入多账号 RPC 路由与会话枚举接口；前端拆分为「用户 / 插件授权 / 消息记录」三标签，主视图采用左侧用户列表 + 右侧独立配置面板。

**Tech Stack:** TypeScript 5.8 (ESM), Node.js >=22 (`node:sqlite`, `node:test`), React 18, `@deepseek-ai/cordis`, `@deepseek-ai/dsh-agent`, `@deepseek-ai/dsh-session-persistence`, `tsdown`.

## Global Constraints

- 严格移除独占模式 UI 与独占接管逻辑，但保持 `dsh-weixin/channel` 公开 API（`registerConsumer` / `registerAgentTools` / `sendToOwner` / `getPushAccess` / `registerCapability` / `requestAccess`）向下兼容。
- 无多级用户角色，无微信斜杠指令，无插队（绝不调用 `agent.steer()`）。
- 顶栏标签名固定为：`用户`、`插件授权`、`消息记录`。
- 推入指定已有 DSH 会话必须同时满足 `routing.mode === 'pinned'`、`routing.allowPinnedSession === true` 且 `routing.pinnedSessionId` 有效。
- 每次改动后必须保证 `npm run typecheck`、`npm run build`、`node --test test/*.test.mjs` 全部通过。

---

### Task 1: 多用户账号配置模型与 SQLite 存储

**Files:**
- Create: `src/accounts/types.ts`
- Create: `src/accounts/store.ts`
- Modify: `src/channel/store.ts`（在初始化 schema 时建 `weixin_accounts` 表并暴露数据库句柄或账号查询辅助方法；消息记录支持按 `accountId` / `bindingEpoch` 过滤）
- Test: `test/account-store.test.mjs`

**Interfaces:**
- Produces:
  - `SessionTargetMode = 'auto' | 'pinned'`
  - `PinnedUnavailablePolicy = 'reject' | 'fallback_auto'`
  - `WeixinAccountRouting`, `WeixinAccountConfig`, `WeixinAccountConfigUpdate`, `WeixinAccountConnectionState`, `WeixinAccountView`, `DshSessionOption`
  - `AccountConfigStore`：`list()`, `get(accountId)`, `create(input)`, `update(accountId, patch, expectedRevision)`, `delete(accountId)`

- [ ] **Step 1: 编写失败测试 `test/account-store.test.mjs`**

覆盖：创建默认账号配置（`allowPinnedSession: false`、`mode: 'auto'`、`onPinnedUnavailable: 'reject'`）、乐观锁更新成功与版本冲突拒绝、启用/停用与 `allowPush` 更新、跨重启持久化、删除账号。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd /Users/patrick/Projects/DSH-WX/dsh-weixin && node --test test/account-store.test.mjs`
Expected: FAIL（模块尚不存在）

- [ ] **Step 3: 实现 `src/accounts/types.ts` 与 `src/accounts/store.ts`**

在 `SqliteChannelStore` 中初始化 `weixin_accounts` 表（主键 `account_id`，列含 `label`, `enabled`, `allow_push`, `routing_json`, `inbound_plugins_json`, `revision`, `created_at`, `updated_at`），并由 `AccountConfigStore` 封装类型安全的读写与乐观锁校验。

- [ ] **Step 4: 构建并运行测试确认通过**

Run: `cd /Users/patrick/Projects/DSH-WX/dsh-weixin && npm run typecheck && npm run build && node --test test/account-store.test.mjs`
Expected: PASS

---

### Task 2: 4 级确定性会话路由策略与指定会话投递

**Files:**
- Create: `src/accounts/session-router.ts`
- Test: `test/session-router.test.mjs`

**Interfaces:**
- Consumes: `WeixinAccountConfig`, `WeixinAccountRouting`, `DshSessionOption` from `src/accounts/types.ts`
- Produces:
  - `listSelectableSessions(ctx, query?): Promise<DshSessionOption[]>`
  - `WeixinSessionRouter`:
    - `routeInbound(input: InboundRouteInput): Promise<InboundRouteOutcome>`
    - `isAccountTurnActive(accountId: string): boolean`
    - `waitForAccountTurnIdle(accountId: string): Promise<void>`
    - `clearAccount(accountId: string): Promise<void>`
    - `dispose(): Promise<void>`

- [ ] **Step 1: 编写失败测试 `test/session-router.test.mjs`**

覆盖以下核心场景：
1. L1 门控：账号 `enabled === false` 静默忽略；重复 `(accountId, peerId, messageId)` 去重。
2. L2 准入闸门：`mode === 'pinned'` 但 `allowPinnedSession === false` 时拒绝投递并回复提示；`allowPinnedSession === true` 且目标会话存在时直接 `followup` 到该会话且**不调用** `restrictWeixinAgent`。
3. 失效处理：目标指定会话不存在或已归档时，`onPinnedUnavailable === 'reject'` 回复提示且 15 秒内同类失败去重；`onPinnedUnavailable === 'fallback_auto'` 降级到自动独立会话并附提示。
4. L3 严格 FIFO 排队：多个微信用户指向同一个指定 `sessionId` 时串行入队（不调用 `steer`），入站内容带 `[微信 · <label>] ` 前缀，队满（20 条）拒绝并提示。
5. L4 精确回传：通过 `agent/inbox/claimed` 按 `messageId` 归属回合，仅回传给发起请求的微信账号；模拟 Web 侧外部 `user` 回合不回传微信。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd /Users/patrick/Projects/DSH-WX/dsh-weixin && node --test test/session-router.test.mjs`
Expected: FAIL

- [ ] **Step 3: 实现 `src/accounts/session-router.ts`**

实现 4 级管线、`ctx.agents.get()` / `ctx.agents.resume()`（带 `[100, 250, 500]` ms 句柄释放重试）、`ctx.sessionPersistence.list()` 会话枚举、集中式 `session/event` + `agent/inbox/claimed` + `agent/inbox/discarded` 监听与精确回传、自动独立会话工具白名单挂载。

- [ ] **Step 4: 构建并运行测试确认通过**

Run: `cd /Users/patrick/Projects/DSH-WX/dsh-weixin && npm run typecheck && npm run build && node --test test/session-router.test.mjs`
Expected: PASS

---

### Task 3: 多账号凭据迁移、长轮询管理器、可控主动推送与宿主 RPC 接入

**Files:**
- Create: `src/accounts/manager.ts`
- Modify: `src/channel/service.ts`（支持多账号主动推送广播到已开启 `allowPush` 的在线账号，移除独占接管检查，保持 `weixinChannel` API 兼容）
- Modify: `src/channel/access-view.ts`（精简独占模式字段，保留推送授权与插件列表视图）
- Modify: `src/plugin.ts`（接入 `WeixinAccountManager` 与 `WeixinSessionRouter`，注册新 RPC 接口：`accounts`, `account-bind-start`, `account-bind-status`, `account-bind-verify`, `account-bind-cancel`, `account-configure`, `account-disconnect`, `sessions`，兼容保留 `channel-access`, `channel-configure`, `message-history`）
- Test: `test/account-manager.test.mjs`

**Interfaces:**
- Consumes: `AccountConfigStore`, `WeixinSessionRouter`, `ChannelRuntime`
- Produces:
  - `WeixinAccountManager`：`initialize()`, `listViews()`, `startBind(accountId?)`, `bindStatus()`, `submitVerifyCode(code)`, `cancelBind()`, `configureAccount(accountId, update)`, `disconnectAccount(accountId)`, `sendProactivePush(params)`, `close()`

- [ ] **Step 1: 编写失败测试 `test/account-manager.test.mjs`**

覆盖：
1. 旧版单账号凭据 `dsh-weixin/ilink-bot` 自动迁移为首个多账号记录（保留 `bindingEpoch`、`allowPush: true`）。
2. 同时管理 2 个微信账号独立长轮询，其中一个凭据过期时仅标红该账号，不影响另一个账号。
3. 主动推送双重门控：插件未授权拒绝；插件授权但用户 `allowPush === false` 跳过；双开时发送带 `[通知 · <source>]` 前缀的消息，且若该账号当前有活跃聊天回合则等待本轮结束后发出。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd /Users/patrick/Projects/DSH-WX/dsh-weixin && node --test test/account-manager.test.mjs`
Expected: FAIL

- [ ] **Step 3: 实现 `src/accounts/manager.ts` 并接入 `src/channel/service.ts`、`src/channel/access-view.ts`、`src/plugin.ts`**

完成多账号凭据管理、扫码状态机、独立长轮询池、双重门控主动推送，并在 `plugin.ts` 暴露完整 RPC。

- [ ] **Step 4: 构建并运行全量后端测试确认通过**

Run: `cd /Users/patrick/Projects/DSH-WX/dsh-weixin && npm run typecheck && npm run build && node --test test/*.test.mjs`
Expected: 所有新旧测试全部 PASS（如旧测试依赖已移除的独占模式，按新契约同步更新）。

---

### Task 4: DSH Web UI 重构（`用户` / `插件授权` / `消息记录`）

**Files:**
- Create: `src/users-panel.tsx`
- Modify: `src/channel-access-panel.tsx`（简化为「插件授权」面板，移除独占模式控件）
- Modify: `src/message-history-panel.tsx`（增加按微信用户筛选下拉框）
- Modify: `src/client.tsx`（顶栏标签更新为 `用户` / `插件授权` / `消息记录`，接入 `UsersPanel`）

**Interfaces:**
- Consumes: `/api/dsh-weixin/accounts`, `account-bind-*`, `account-configure`, `account-disconnect`, `sessions`, `channel-access`, `channel-configure`, `message-history`

- [ ] **Step 1: 实现 `src/users-panel.tsx`**

按 `ui-ux-pro-max` 规范实现：
- 左侧用户列表 + 顶部「+ 扫码添加微信用户」按钮与扫码弹窗（二维码、状态提示、手机验证码输入、刷新/取消）。
- 右侧独立配置面板：备注名编辑、启用/停用、重新扫码、解除绑定二次确认；会话路由卡片（`auto` 自动独立会话 vs `pinned` 推入指定 DSH 会话，含 `allowPinnedSession` 显式准入勾选、带搜索的 DSH 会话下拉选择器、`onPinnedUnavailable` 失效策略）；独立主动推送开关；独立插件工具白名单；乐观锁保存与刷新。

- [ ] **Step 2: 更新 `src/channel-access-panel.tsx`、`src/message-history-panel.tsx`、`src/client.tsx`**

- 顶栏标签改为 `用户`、`插件授权`、`消息记录`。
- `ChannelAccessPanel` 专注展示全局推送限制开关与各插件工具/推送授权状态。
- `MessageHistoryPanel` 支持按微信账号筛选消息。

- [ ] **Step 3: 最终类型检查、完整构建与全量测试验证**

Run: `cd /Users/patrick/Projects/DSH-WX/dsh-weixin && npm run typecheck && npm run build && node --test test/*.test.mjs`
Expected: `tsc`、client bundle (`tsdown`) 与全部测试 0 错误通过。
