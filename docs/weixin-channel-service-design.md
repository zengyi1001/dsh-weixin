# 微信 ClawBot 通道服务化设计

微信 ClawBot 把一个微信私聊接入 DSH 的多条独立会话。用户可以在同一个窗口聊日常话题、让周报插件生成文件，再回到原来的周报追问。**微信私聊是收发地址，会话是路由和上下文归属的单位。**

微信插件内部承担两个职责。**微信通道**负责接收、授权、路由、入箱和回传。**内置 ClawBot**负责普通聊天、角色和 Agent 执行。内置 ClawBot 与周报插件使用同一套会话收件箱，各自维护业务上下文。

## 1. 设计目标和原则

| 设计原则 | 如何落实 |
| --- | --- |
| **一个微信入口，多条独立会话** | 同一个私聊可以同时有日常聊天、官网周报和销售周报。每条会话有独立 ID、消费方和待答问题。用户换话题时，无需切换微信窗口或记住命令。 |
| **通道和业务分工** | 通道管理消息流转和权限。业务能力的描述、提示词、执行逻辑和产物由业务方管理。内置 ClawBot 也声明自己的能力，并从收件箱领取消息。 |
| **先确认归属，再交付正文** | 路由按会话关联处理续聊，按能力描述处理新任务。模型只从授权候选中提交选择。清楚的回复直接续接，归属有歧义时向用户确认。 |
| **先入库，再通知业务方** | SQLite 持久化入站消息。通知只提示有消息可领，消费发生在业务方主动领取时。消费者暂停或重启，已入箱的消息仍可恢复。 |
| **路由权、收发权和执行权分别检查** | 业务插件主动申请通道权限，用户在 DSH Web 审批。通道用宿主安装身份、绑定、能力和会话校验来件、领取和回传。DSH 工作区及工具仍由执行方按原权限管理。 |

承载范围是同一个 DSH profile 内的微信私聊。普通 ClawBot 沿用绑定账号的私聊入口。第三方能力的自动入站和出站授权限于扫码本人。群聊、跨进程通道以及把所有 DSH Web 会话同步到微信都超出这个通道契约。

## 2. 架构和职责

```mermaid
flowchart LR
    User["用户的微信私聊"]
    Web["DSH Web 审批"]
    Report["周报等第三方插件"]
    Agent["DSH Agent、角色历史与工具"]

    subgraph Plugin["微信插件"]
        direction TB
        Transport["iLink 连接与消息收发"]
        subgraph Channel["微信通道"]
            Access["能力登记和权限"]
            Route["路由及结果复核"]
            Inbox[("会话收件箱")]
            Delivery["出站队列及回执"]
        end
        Builtin["内置 ClawBot 业务"]
    end

    User <-->|iLink| Transport
    Transport --> Route
    Web --> Access
    Access --> Route
    Route --> Inbox
    Builtin -->|领取与确认| Inbox
    Report -->|领取与确认| Inbox
    Builtin <-->|执行及历史| Agent
    Builtin -->|回写结果| Delivery
    Report -->|回写结果| Delivery
    Delivery --> Transport
```

- **微信通道**持有扫码连接，识别私聊、处理通道权限、保存会话目录、完成路由和投递。普通聊天和业务插件共用持久化队列与出站回执。
- **内置 ClawBot**注册自己的能力名称、用途和例句。它按发送者和当前角色找到对应的 DSH Agent，管理提示词、模型、历史和工具调用。微信入口的角色指令与本人审批回复先由已有控制逻辑处理。
- **第三方插件**通过 Cordis 服务 `ctx.weixinChannel` 登记身份与能力，申请权限并领取消息。它维护业务状态，使用会话内的回复句柄提交结果。同一个插件可以承接多个独立会话。
- **DSH 会话适配器**遵循同样的消费契约。内置 ClawBot 持有自己创建或恢复的原生 DSH 会话。如果适配器连接一个已有的 Web 会话，授权绑定应显式指向原 DSH session ID，并以微信来件的请求 ID 追踪执行结果。自动回传只接受可归因到该来件的结果，工作区权限与工具审批继续由宿主控制。

这套分工让「生成周报」和「普通聊天」可以使用不同的执行逻辑，同时共享身份、去重、回传和故障恢复机制。改变角色提示词或周报生成方式，业务方的改动留在各自的模块内。 [内置能力描述](../src/clawbot-capability.ts) · [Cordis 服务](../src/channel/service.ts) · [角色系统设计](role-system-design.md)

### 2.1 私聊、业务能力和会话

```mermaid
flowchart LR
    Peer["微信私聊"]
    Default["会话 A · 默认角色聊天"]
    Website["会话 B · 官网周报"]
    Sales["会话 C · 销售周报"]
    Native["内置能力 · ClawBot 日常对话"]
    Weekly["第三方能力 · 生成周报"]
    History["原生 DSH 会话及历史"]
    Draft1["官网草稿与待答问题"]
    Draft2["销售草稿与待答问题"]

    Peer --> Default
    Peer --> Website
    Peer --> Sales
    Default -->|归属| Native
    Website -->|归属| Weekly
    Sales -->|归属| Weekly
    Default --> History
    Website --> Draft1
    Sales --> Draft2
```

| 标识 | 关联对象 |
| --- | --- |
| `bindingEpoch` 与 `peerId` | 当前微信绑定与私聊。用于限定消息能在哪个范围被读取、处理和回复。 |
| `consumerId` 与能力 ID | 宿主确认的插件身份及其可执行能力。通道为登记的能力生成稳定的 `targetId`。能力描述用来选择谁能承接新会话。 |
| `conversationId` | 一条可续接会话。SQLite 沿用 `interactions.interaction_id`。内置聊天的会话作用域由绑定、发送者和角色确定。原生 DSH session ID 由该消费方保存。 |
| `requestId` | 一条入站请求的稳定标识。续聊沿用会话 ID，每条消息有自己的请求 ID。消费者用它识别重复领取。 |
| `stateRef` 与 `waitId` | 前者引用消费方自己的业务状态，例如周报草稿。后者标识一条有效的待答问题，供通道判断后续回复归属。 |

## 3. 路由原理

路由先区分「接续哪条已有会话」，再决定「需要开新会话时用哪项能力」。这两个问题由不同信息回答。已有会话提供名称、归属、简短上下文和待答问题。业务能力提供名称、用途和例句。例如「把销售周报再缩短一点」依赖已存在的销售周报会话。「新做一份销售周报」依赖已授权的生成周报能力。

```mermaid
flowchart TD
    Start["收到私聊消息"] --> Control{"角色指令或本人审批答复？"}
    Control -->|是| Command["交给对应控制逻辑"]
    Control -->|否| Eligible{"可进入第三方通道路由？"}
    Eligible -->|否| Default["当前角色的 ClawBot 会话"]
    Eligible -->|是| Filter["按绑定、私聊和授权构造候选"]
    Filter --> Exact{"明确点名、登记例句或确定的待答？"}
    Exact -->|可确定| Verify["校验归属、授权和会话状态"]
    Exact -->|多个明确匹配| Ask["向用户澄清具体是哪条"]
    Exact -->|命中不了| Router{"有可用语义 Router？"}
    Router -->|有| Judge["返回续接、新建、澄清或默认"]
    Router -->|无| Default
    Judge -->|续接或新建| Verify
    Judge -->|澄清| Ask
    Judge -->|默认聊天| Default
    Judge -->|超时或无效结果| Retry["提示用户明确会话或能力"]
    Verify -->|有效| Inbox["写入所选会话收件箱"]
    Verify -->|授权或会话已变化| Stop["提示当前状态"]
    Default --> Inbox
```

确定性路径覆盖显式点名、完整例句和已登记的期望答案。周报问「本周还是上周」，用户在回答前发一句无关的日常问题，这条日常问题走 ClawBot 会话，周报的等待仍保留。若两个有效问题都接受「本周」，通道让用户确认是官网周报还是销售周报。选定后，通道把原答复交给选中的会话。已登记的待答问题存入 SQLite。通道发出的多候选澄清选择保存在当前 Host 进程内，重启后需要重新澄清。

### 3.1 能力描述如何进入每次模型调用

业务插件登记能力描述。微信通道在当前私聊需要语义判断时，读取当下获准的能力、可续聊会话和待答问题，传给 `weixinChannelRouter.decide()`。因此配置变更或撤权可以直接反映在下一次候选里。模型从本轮输入取得完整的分派依据，工作区和其他私聊内容留在各自的访问范围内。

```mermaid
flowchart LR
    Register["插件注册的名称、用途、例句"] --> Select["通道收集本次授权候选"]
    State["已有会话及待答问题"] --> Select
    Message["当前用户消息"] --> Select
    Select --> Candidate["本轮结构化输入"]
    Candidate --> Router["仅决策的 Router"]
    Router --> Choice["候选 ID 与决定类型"]
    Choice --> Gate["通道复核当前授权"]
    Gate --> Inbox["归入会话或创建会话后入箱"]
```

例如用户说「另外做一份销售周报」，输入可以同时包含「官网周报，等候确认周期」「生成周报，按项目和周期整理进展」及「查询周报，检索已生成文件」。Router 返回「用生成周报开新会话」及该能力的 ID。通道解析 ID、复核授权并入箱。需要补充业务参数时，由获得该消息的消费方在会话里追问。

宿主提供的 `weixinChannelRouter` 优先。其余情况下默认使用 DSH 默认模型做一次路由判断，工具列表为空。配置 `channelModelRouting: false` 可关闭内置模型路由。两种 Router 都交回结构化决定。公开 SuperAgent 原型把候选送给主会话，默认接受流程会创建 Ticket 并分配任务。微信适配入口只取回由候选 ID 表示的路由决定，业务执行在消息入箱后由消费方负责。Router 超时、输出格式错误或返回越界 ID 时，通道提示用户明确会话或能力，确定性入口仍可用。 [路由接口与校验](../src/channel/router.ts) · [内置 DSH 模型入口](../src/channel/model-router.ts) · [SuperAgent 原型架构](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/007-architecture.md)

## 4. 收件箱和插件消费

调用 `registerCapability()` 得到该能力的收件箱句柄。插件可用 `onAvailable()` 订阅可领通知，并在启动时先领取积压消息。通知由微信通道发出，消息正文经 `claimNext()` 授权读取。消费方可以在收到消息后回写文本、文件或追问，处理完成后通过 `ack()` 确认。短暂失败可用 `release()` 释放，等待回退时间后重领。 [收件箱契约](../src/channel/contract.ts) · [周报插件接入示例](../examples/weekly-report/README.zh_CN.md)

### 4.1 普通聊天和周报如何在一个窗口交替

```mermaid
sequenceDiagram
    participant U as 微信用户
    participant W as 微信通道
    participant S as 持久化收件箱
    participant C as 内置 ClawBot
    participant P as 周报插件

    U->>W: 记住代号青竹
    W->>S: 写入当前角色会话
    C->>S: 领取并交给自己的 DSH Agent
    C->>W: 回写结果并确认消费
    W-->>U: 记住了

    U->>W: 生成一份每周业务报告
    W->>S: 创建周报会话并入箱
    W-->>P: 通知有消息可领
    P->>S: 领取首条请求
    P->>W: 登记周期待答问题并确认消费
    W-->>U: 请回复本周或上周

    U->>W: 我刚才让你记住的代号是什么？
    W->>S: 写入当前角色会话
    C->>W: 回写青竹
    W-->>U: 青竹

    U->>W: 上周
    W->>S: 认领待答问题并将上周写回周报会话
    P->>S: 领取答复和原草稿引用
    P->>W: 回写周报文件并确认消费
    W-->>U: 上周周报附件
```

这条链路可以交替进行，因为待答问题指向一条具体会话。等周期的周报不会接管整段微信私聊，日常聊天也不会消费周报的等待状态。日常会话里的「青竹」留在对应的 DSH 历史，周报插件收到的仍是自己的请求和草稿引用。

### 4.2 事务、租约和恢复

```mermaid
stateDiagram-v2
    state "待领取" as Pending
    state "已领取" as Leased
    state "已确认" as Acked
    state "已终止" as Closed
    [*] --> Pending : 入箱事务提交
    Pending --> Leased : 检查权限与会话顺序
    Leased --> Acked : 消费方确认
    Leased --> Pending : 释放或租约到期后可重新领取
    Pending --> Closed : 撤权、过期或达到重试上限
    Leased --> Closed : 撤权使租约失效
    Acked --> [*]
    Closed --> [*]
```

- **入箱事务。** 通道在 SQLite 同一事务中按绑定、私聊和微信消息 ID 去重，创建或验证会话，认领有效的待答问题，再写入收件箱。这样，回复「上周」时，系统可以把「问题已回答」和「答复已经入箱」作为一次提交。
- **租约和顺序。** 一个会话同一时刻只领取一条未确认消息，并按先后处理。不同会话可并行。领取带期限，过期的领取无法继续确认或回写。内置 ClawBot 等待 DSH 执行期间续租，以容纳模型执行和审批等待。
- **至少一次消费。** 插件在完成业务步骤前退出，恢复后可领回同一个 `requestId`，因此业务方要以请求 ID 对业务操作去重。内置 ClawBot 用稳定的请求 ID 对应 DSH 用户消息。已完成的原生回合可以恢复结果，先前中断且无法确认完成的回合由用户重新发起。
- **重试与保留。** 释放后的记录按退避重新可领。每个绑定和私聊最多保留 100 条待处理或已领取的消息。默认租约为 60 秒，记录保留期为 24 小时，最多领取 6 次。确认、撤权或过期后清除来件正文，保留状态和去重标识。通知丢失时，插件启动可重新领取，通道也会唤醒到期重试的消费方。

## 5. 授权与数据边界

| 权限 | 授权范围 |
| --- | --- |
| 接收用户点名或自动分派 | 按安装身份、业务能力、绑定版本和入站方式审批。新会话只能使用当前可用且获授权的能力。 |
| 在会话内回复或提问 | 根据已领取的会话与请求校验正文、回复类型、租约和权限。回传私聊地址由通道从绑定和会话确定。 |
| 主动推送 | 单独授予发文字或文件的权限，目的地为绑定本人。获准响应会话的能力通过该会话回复。 |
| 使用宿主工作区和工具 | 由执行方原有的 DSH 权限与审批流程约束。连接或路由到一个会话只确定交付关系。 |

通道在构造候选、入箱、领取和实际发送时分别检查有效范围。撤权会使尚未领取的相关消息和旧租约失效，解绑后的新绑定使用独立版本。对已开始的外部动作，通道保留其已知状态。微信凭据和私聊回复令牌由连接层与 DSH 凭据服务保存，SQLite 收件箱和路由输入只传递完成各自职责所需的信息。 [权限服务](../src/channel/service.ts) · [凭据及入站接线](../src/plugin.ts)

### 5.1 数据存在哪里

通道在每个 DSH profile 的 `dsh-weixin/channel.sqlite` 保存目录和消息状态，数据库使用 SQLite WAL。下图表示逻辑关联，具体外键和索引见存储模块。

```mermaid
erDiagram
    consumers ||--o{ targets : "注册能力"
    targets ||--o| inbox_capabilities : "登记收件箱能力"
    consumers ||--o{ access_requests : "申请权限"
    access_requests ||--o{ grants : "审批许可"
    targets ||--o{ interactions : "承接会话"
    interactions ||--o{ reply_waits : "等待回复"
    interactions ||--o{ inbound_inbox : "保存待领消息"
    inbound_receipts ||--o| inbound_inbox : "以请求 ID 关联"
    outbound_deliveries ||--|{ delivery_parts : "记录发送分片"
```

| 数据 | 存储与归属 |
| --- | --- |
| 插件能力、授权、会话归属及等待 | 通道 SQLite 的 `consumers`、`targets`、`access_requests`、`grants`、`interactions`、`reply_waits`。 |
| 入站正文、去重和租约 | `inbound_inbox` 保存有限期正文和租约，`inbound_receipts` 保存微信消息与请求的去重关系。 |
| 出站回执 | `outbound_deliveries` 与 `delivery_parts` 保存幂等键、摘要和分片状态。待发正文和文件由当前发送队列持有。 |
| 绑定凭据和回复令牌 | DSH 凭据服务。普通 ClawBot 的私聊投递上下文按绑定和发送者区分。 |
| DSH 历史、业务状态和产物 | DSH 承担原生会话与工作区上下文，业务插件维护草稿和文件，通道只关联执行方及其状态引用。 |

同一角色的普通聊天仍复用原 DSH 会话。接入通道收件箱时，保留历史中的会话 ID，并给收发流程增加稳定的请求 ID。业务插件自己的草稿和产物可独立恢复。 [SQLite 表与事务](../src/channel/store.ts) · [ClawBot 会话与恢复](../src/chat.ts)

### 5.2 回复如何走回微信

内置 ClawBot 的普通对话结果与会话内文件，以及第三方插件回写的文字、文件，共用出站队列。通道按绑定、发送方和幂等键记录提交，文本按平台限制分片，附件走 iLink 媒体上传。队列实际发送前复核授权，文件上传完成后再次检查是否还能发送消息。

**消费确认和发送回执回答两个问题。** `ack()` 表示业务端确认处理了入站请求。`accepted` 表示 iLink 接受了出站提交，未提供微信端已读确认。收到部分回执时保留分片结果。对网络中断且结果未知的发送，不盲目重发。内置 ClawBot 在恢复已完成回合时，可以用原幂等键重试确定未提交的回复。 [出站队列与回执](../src/channel/delivery.ts) · [iLink 消息模型](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md#weixinmessage)

## 6. 这个架构带来的能力

| 场景 | 机制如何带来结果 |
| --- | --- |
| **一个微信窗口里交替工作** | 会话有稳定 ID，追问带具体归属。用户可以在两次周报操作之间聊天，回来时直接回答原问题。 |
| **功能可以由其他插件独立提供** | 插件通过能力描述参与路由，通过收件箱执行。加一个新业务只需要登记能力、申请权限并实现消费逻辑，无需改 ClawBot 的角色或 iLink 收发。 |
| **规则与模型各自承担合适的判断** | 确定关系时走规则。需要语义理解时给 Router 有界候选，让模型判断归属。通道复核决定，业务方保留执行权。 |
| **业务执行与网络收发各自恢复** | 入站去重、会话顺序和租约形成可恢复交接，出站有独立回执。暂停消费者、撤权或网络结果未知时，可以明确区分来件有没有入箱、业务有没有确认、微信有没有接受提交。 |
