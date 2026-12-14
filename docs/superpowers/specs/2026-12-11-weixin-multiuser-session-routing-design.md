# DSH 微信插件：多用户管理、会话路由策略与指定会话投递设计

> 日期：2026-12-11  
> 适用仓库：`dsh-weixin`

## 1. 背景与目标

原版 `dsh-weixin` 仅支持单个微信账号扫码绑定，且为了把微信消息接入角色扮演等特定业务会话，引入了「普通模式 / 独占模式」的二元切换与独立的插件收件箱。随着多用户接入与复用已有 DSH 会话的需求出现，这套机制变得冗余且受限。

本次改造的目标是收敛为一个更简洁、统一、可控的架构：

1. **移除独占模式**：不再区分「普通模式 / 独占模式」。微信消息能够直接投递到任意获准的已有 DSH 会话（例如角色扮演会话、项目开发会话）并保留该会话原有能力，独占模式的业务诉求被自然覆盖。
2. **多微信用户扫码接入**：支持多个微信用户同时扫码绑定到同一个 DSH 实例，各自维护独立长轮询与独立配置。
3. **无角色、无斜杠命令、无插队**：不引入多级用户角色，不依赖微信内斜杠指令，不支持打断/插队；所有路由与权限均在 DSH Web 中按用户独立配置，消息严格按顺序排队执行。
4. **显式可控的会话投递准入**：明确控制「是否允许微信把消息投递给某个 DSH 会话」，防止微信侧意外向敏感会话注入消息。
5. **可控的主动推送**：保留第三方插件主动推送能力，但必须同时满足「插件获得推送授权」和「目标微信用户开启接收推送」两道门，且推送不污染聊天上下文、不打断进行中的对话。

---

## 2. 多微信用户体系与数据模型

微信 iLink 协议每次扫码均产生独立凭据 `{ token, botId, ownerId, baseUrl }`。底层由单账号模型升级为**多账号注册表 + 独立长轮询管理器**。

### 2.1 账号与配置模型

```ts
export type SessionTargetMode = 'auto' | 'pinned'

export interface WeixinAccountRouting {
  /** auto: 自动创建并复用微信专属独立会话；pinned: 投递到指定的已有 DSH 会话 */
  mode: SessionTargetMode
  /** 显式准入开关：是否允许该微信用户将消息投递到指定的已有 DSH 会话（默认 false） */
  allowPinnedSession: boolean
  /** 当 mode === 'pinned' 且 allowPinnedSession === true 时的目标 DSH 会话 ID */
  pinnedSessionId?: string
  /** 目标会话标题快照，用于会话被删除/归档时展示 */
  pinnedSessionTitle?: string
  /** 当指定的已有会话不可用（已删除/已归档/打开失败）时的策略：reject（默认，拒绝并提示）或 fallback_auto（降级到独立会话） */
  onPinnedUnavailable: 'reject' | 'fallback_auto'
}

export interface WeixinAccountConfig {
  accountId: string
  /** 可编辑的展示备注名，默认回退到 botId 或脱敏 ownerId */
  label: string
  /** 总开关：关闭后停止该账号轮询与收发，保留凭据与配置 */
  enabled: boolean
  /** 用户级主动推送开关（默认 false，首次迁移的旧主账号保持 true） */
  allowPush: boolean
  /** 路由配置（每用户独立） */
  routing: WeixinAccountRouting
  /** 在自动独立会话中允许 Agent 调用的插件工具名单（consumerId 列表） */
  inboundPlugins: string[]
  /** 乐观锁版本号，防止多窗口并发覆盖 */
  revision: number
  createdAt: number
  updatedAt: number
}
```

### 2.2 存储与旧数据迁移

- **凭据存储**：在 `ctx.credentials` 中以 `dsh-weixin/accounts`（索引）与 `dsh-weixin/account-auth-<accountId>`（各账号 `{ token, botId, ownerId, baseUrl, bindingEpoch }`）持久化，避免单条记录过大并隔离单账号解绑。
- **配置与消息记录**：在现有 SQLite（`SqliteChannelStore`）新增 `weixin_accounts` 表保存 `WeixinAccountConfig`，并在路由记录与消息记录中补充 `account_id` 维度。
- **自动迁移**：启动时若存在旧版单账号凭据 `dsh-weixin/ilink-bot` 且尚无多账号记录，自动将其迁移为首个 `WeixinAccount`（`label: '默认微信账号'`、`enabled: true`、`allowPush: true`、沿用原有 `inboundPlugins` 与 `bindingEpoch`），确保平滑升级。

### 2.3 多账号长轮询管理器（`AccountManager`）

- 管理 `Map<accountId, RunningAccount>`，每个 `enabled === true` 的账号运行独立的 `getUpdates` 长轮询循环、去重游标与重试退避。
- 新增扫码绑定在独立状态机中运行，**不影响**已在线账号的消息收发。
- 单账号出现 `ExpiredCredentialError` 时仅将该账号状态标记为 `expired` 并在 UI 提示重新扫码，不拖垮其他在线账号。
- 支持随时停用/启用、修改备注、重新扫码刷新凭据、或彻底解除绑定（清理凭据、停止轮询并清理未投递队列）。

---

## 3. 会话路由策略（4 级确定性排队管线）

所有入站消息统一经过 4 级管线，**无斜杠命令分支、无模型路由猜测、无插队**：

```
微信入站消息 (accountId, sender, messageId, contextToken, items)
  │
  ▼ L1 幂等与账号门控
    - 校验账号存在且 enabled === true；否则忽略
    - 校验仅处理私聊消息（忽略群聊与非文本/媒体系统事件）
    - 按 (accountId, peerId, messageId) 去重
    - 更新该账号最近一次有效的 reply contextToken（用于主动推送）
  │
  ▼ L2 目标会话解析与准入校验（核心安全闸门）
    - 读取该 accountId 当前的 WeixinAccountConfig.routing
    - 分支 A（auto）：解析/创建该账号在 weixin/workspace 下的独立 DSH 会话
    - 分支 B（pinned）：
        1. 校验 allowPinnedSession === true 且 pinnedSessionId 非空
        2. 核验目标会话存在且未归档
        3. 若校验失败：
           - onPinnedUnavailable === 'reject' → 不投递，向微信回复明确提示（带 15s 同类失败去重）
           - onPinnedUnavailable === 'fallback_auto' → 降级到自动独立会话，并在首条回复前附轻量提示
  │
  ▼ L3 目标会话严格 FIFO 排队（不支持插队）
    - 锁粒度为目标 sessionId（不是 accountId），确保多个微信用户指向同一指定会话时严格串行
    - 队满上限（默认 20 条）时拒绝新入队并回复「当前会话待处理消息较多，请稍后再试」
    - 仅调用 agent.followup()，绝不调用 agent.steer() 或打断进行中的回合
  │
  ▼ L4 回合归属与精确回传
    - 入队前生成唯一 messageId，登记到 pendingTurns[sessionId].set(messageId, { accountId, sender, contextToken, requestId })
    - 监听 agent/inbox/claimed({ agent, message, turn })：
        - 命中 pendingTurns → 本回合标记为微信触发，记录发起账号与 contextToken，开启微信输入状态（typing）
        - 未命中 → 视为 DSH Web 续聊或内部回合，本轮结束时不回传微信
    - 监听 session/event (assistant/message + turn/end)：
        - 仅当本回合归属微信时，把最终文本（及工具产生的附件）回传给对应的发起账号
```

### 3.1 自动独立会话 vs 指定已有会话的行为边界

| 维度 | 自动独立会话（`auto`） | 指定已有 DSH 会话（`pinned`） |
| --- | --- | --- |
| 工作目录与预设 | 固定 `weixin/workspace` + `dsh-weixin-restricted` | **保留原会话自身的工作目录、预设与历史** |
| 工具权限 | 仅限微信基础工具 + 该用户勾选的 `inboundPlugins` | **保留原会话原有工具权限**（因此必须经显式 `allowPinnedSession` 准入开关确认） |
| 系统提示词 | 注入微信 ClawBot 系统提示 | **不篡改**原会话系统提示 |
| 多人汇聚区分 | 每账号隔离，无共享 | 当目标会话被多个微信用户共同指向时，入站文本自动前置 `[微信 · <备注名>] ` |
| DSH Web 续聊回传 | 不回传微信 | 不回传微信（严格按 `messageId` 归属回传） |

### 3.2 指定已有会话的技术接入细节

1. **枚举可选会话**：后端新增 `dsh-weixin/sessions` RPC，通过 `ctx.sessionPersistence.list()` 读取现有未归档会话（返回 `sessionId`、标题、`cwd`、最后更新时间、是否当前在内存中活跃），供 Web UI 下拉搜索选择。
2. **附着到目标会话**：
   - 优先调用 `ctx.agents.get(sessionId)`：若该会话正在 DSH Web 中打开，直接拿到活跃 `Agent` 实例并调用 `agent.followup()`，**不附加 `restrictWeixinAgent`**，也不干扰 Web 界面。
   - 若不在内存中，调用 `ctx.agents.resume({ resumeSessionId: sessionId, agentOptions: ctx.agentDefaultModel.currentSelection(), signal })` 恢复会话后再 `followup()`；捕获 `SessionPersistenceNotFoundError`、已归档错误、以及活跃写句柄冲突（短间隔重试 `[100, 250, 500]` ms，失败后按 `onPinnedUnavailable` 处理）。
3. **跨账号共享监听**：`session/event`、`agent/inbox/claimed`、`agent/inbox/discarded` 由统一的 `SessionRouter` 单例集中监听，按 `sessionId` 分发到对应的 `pendingTurns` 记录，避免多个微信账号重复挂载监听器。

---

## 4. 主动推送与第三方插件兼容

### 4.1 双重门控模型

第三方插件（如任务看板、自动化任务）通过 `weixinChannel` 发起主动推送时，必须同时满足两道门控：

1. **插件侧授权**（全局配置）：
   - 默认开启「仅授权插件可主动推送」（`pushRestricted: true`）。
   - 只有在「插件授权」页获批的插件（`pushPlugins`）才允许发起推送。
2. **用户侧开关**（按用户独立配置）：
   - 推送仅投递给同时满足 `enabled === true`、`allowPush === true`、在线且拥有有效 `contextToken` 的微信用户。
   - 没有任何用户开启推送时，返回明确的未投递状态，不静默吞错。

### 4.2 防会话干扰机制

- **上下文隔离**：主动推送通过独立出站队列（`DeliveryQueue`）直发微信，**不写入**任何 DSH 会话历史，避免污染 Agent 记忆。
- **来源标识**：推送文本自动加来源前缀（例如 `[通知 · 任务看板]`），在微信私聊窗内与正常回复清晰区分。
- **回合避让**：对单个微信账号的出站管道串行化；若该账号当前有正在执行并即将发送回复的微信聊天回合，推送自动排在本轮回复之后发出，不插在对话中间。

### 4.3 对现有 `weixinChannel` API 的兼容性

- 保留 `registerConsumer()`、`registerAgentTools()`、`sendToOwner()`、`getPushAccess()` 全部公开方法，第三方插件无需重写。
- 废弃独占模式相关行为：`exclusiveAccess` 始终返回 `undefined`；旧插件若仍调用 `registerCapability()` / `requestAccess()`，接口保持兼容不抛异常，但不再作为独占接收方接管通道。

---

## 5. DSH Web UI 设计

遵循 `ui-ux-pro-max` 规范（明确信息层级、表单近场反馈、键盘与无障碍语义、响应式布局、无 emoji 充当图标），将「微信 ClawBot」页面重构为三个顶栏标签：

1. **`用户`（默认主视图）**
   - **左侧：已绑定微信用户列表**
     - 顶部操作：「+ 扫码添加微信用户」主按钮。点击后弹出扫码卡片（展示二维码、扫码进度、手机验证码输入框、取消/刷新），扫码过程不中断其他已在线账号。
     - 列表项展示：备注名、在线状态指示（绿色在线 / 琥珀色重连中 / 红色凭据过期 / 灰色已停用）、当前路由标签（`独立会话` 或 `指定会话`）、推送状态徽章。
   - **右侧：当前选中用户的独立配置面板**
     - **账号头部**：内联编辑备注名、显示 Bot ID / 状态、总开关（启用/停用）、重新扫码、解除绑定（带二次确认）。
     - **会话路由卡片**：
       - 单选「自动独立会话」或「推入指定 DSH 会话」。
       - 选中「推入指定 DSH 会话」时，展示：
         1. 显式准入勾选框：**「允许微信向指定已有 DSH 会话投递消息」**（附安全说明：该会话将保留原有工作目录和工具权限）。
         2. 带关键词搜索的 **DSH 会话选择器**（列出标题、工作目录路径、最近活跃时间，并带刷新按钮）。
         3. 失效策略选择：「拒绝并提示用户（默认）」或「自动降级到独立会话」。
     - **主动推送开关**：独立切换「接收已授权插件的主动推送」，并说明推送不写入聊天上下文。
     - **插件工具权限**（在独立会话时生效）：勾选该用户微信会话可调用的业务插件工具列表。
     - **底部保存栏**：草稿脏状态检测、乐观锁保存与刷新按钮。
2. **`插件授权`**
   - 集中展示已接入 `weixinChannel` 的业务插件列表：是否提供通用工具、是否支持主动推送、全局「仅授权插件可主动推送」开关及逐插件推送授权勾选。
3. **`消息记录`**
   - 沿用现有「按时间 / 按业务」视图，新增顶部**微信用户筛选器**（全部用户 / 指定某用户），消息详情展示所属微信账号与目标 DSH 会话 ID。

---

## 6. RPC 接口规划

| 接口路径 | 方法 | 用途 |
| --- | --- | --- |
| `/api/dsh-weixin/accounts` | POST | 获取所有已绑定微信用户列表、实时连接状态与配置 |
| `/api/dsh-weixin/account-bind-start` | POST | 启动新增扫码绑定（或指定 `accountId` 刷新凭据） |
| `/api/dsh-weixin/account-bind-status` | POST | 轮询扫码绑定状态与二维码 |
| `/api/dsh-weixin/account-bind-verify` | POST | 提交手机端显示的验证码 |
| `/api/dsh-weixin/account-bind-cancel` | POST | 取消进行中的扫码绑定 |
| `/api/dsh-weixin/account-configure` | POST | 保存单个用户的独立配置（含乐观锁 `expectedRevision`） |
| `/api/dsh-weixin/account-disconnect` | POST | 解绑并移除指定微信账号 |
| `/api/dsh-weixin/sessions` | POST | 枚举当前 DSH 可选的已有会话列表（支持按关键词过滤） |
| `/api/dsh-weixin/channel-access` | POST | 获取插件授权状态与推送策略（复用并精简独占字段） |
| `/api/dsh-weixin/channel-configure` | POST | 保存全局推送授权策略 |
| `/api/dsh-weixin/message-history` | POST | 查询消息记录（新增可选 `accountId` 过滤参数） |

---

## 7. 错误处理与边界条件

- **并发修改配置**：`account-configure` 与 `channel-configure` 均校验 `expectedRevision`，冲突返回错误并提示刷新，不静默覆盖。
- **目标会话被归档或删除**：`pinned` 路由实时检测失败后，按 `onPinnedUnavailable` 执行；同一账号同一原因在 15 秒内只向微信提示一次，避免刷屏。
- **热重载与句柄释放窗口**：`ctx.agents.resume()` 若命中「already owned by an active write handle」，自动执行 `[100, 250, 500]` ms 短退避重试。
- **单账号凭据过期**：仅暂停该账号并标红，其他账号正常收发；用户点击「重新扫码」后原地刷新凭据，不丢失其路由配置。
- **解绑清理**：解除绑定时中止该账号轮询、释放会话待处理映射，并撤销其未发出的出站队列项。

---

## 8. 测试与验收计划

1. **单元测试（`node --test`）**
   - 多账号注册表与旧单账号凭据自动迁移测试。
   - 4 级路由管线测试：`auto` 独立会话、`pinned` 准入开关关闭时拒绝、`pinned` 准入开启时精确投递、`pinned` 会话不存在/归档时的 `reject` 与 `fallback_auto` 行为及 15 秒防刷屏去重。
   - 并发排队测试：多个微信用户同时推入同一个指定 `sessionId` 时严格 FIFO 串行、无插队、发送者标注正确，且回复精确回传给各自发起账号。
   - 回合归属测试：向指定会话注入非微信（Web）`user` 回合时，不触发微信回传。
   - 主动推送测试：插件未授权拒绝、插件授权但用户 `allowPush=false` 不发、双开正常发且带来源前缀、进行中回合避让。
2. **类型检查与构建**
   - `npm run typecheck`、`npm run build`、`node --test test/*.test.mjs` 全量通过。
3. **Web UI 验收**
   - 多账号扫码、备注修改、停用/启用、指定会话选择与准入开关确认、插件推送开关及消息记录按用户筛选端到端验证。
