# 微信通道第三方插件接入指南

本指南面向 DeepSeek Harness（DSH）Host 插件开发者。业务插件可以在同一个微信私聊里接收分派给自己的请求、回复和追问，也可以在后台任务实际结束后主动推送结果。用户在 DSH Web 批准同一份通道申请，插件就能使用该申请里包含的收发能力。

指南以 `dev` 分支当前构建的 `weixinChannel.apiVersion === 1` 为准。示例使用公开类型入口 `dsh-weixin/channel`，已在 DSH `0.2.3-alpha.2` 的 Web profile 联调。接入时请使用包含收件箱以及按 `targetId` 主动发送接口的构建。可从包的类型声明核对接口。 [公开入口](../src/channel/api.ts) · [服务契约](../src/channel/service.ts)

## 1. 接入前的分工

| 谁负责 | 职责 |
| --- | --- |
| 微信通道 | 管理扫码绑定、授权、消息路由、收件箱和投递回执。 |
| 业务插件 | 声明业务能力，维护会话状态，执行任务、校验业务操作的确认并保存结果。 |
| DSH Host | 加载插件，提供会话、工作区、模型和工具权限。 |

业务插件与微信插件应安装在**同一个 DSH profile**。在 Host 插件的 Cordis 作用域调用 `ctx.weixinChannel`，由 DSH 加载器核验插件身份。微信凭据由微信插件管理，第三方插件通过通道发送给绑定的扫码账号。普通 ClawBot 聊天与业务插件可以共用一个微信私聊入口，每条业务会话拥有自己的 `conversationId`。 [通道设计](weixin-channel-service-design.md)

## 2. 安装、登记能力和申请授权

1. 在同一个 profile 安装微信插件和业务插件。已经构建好的本地业务插件可通过 `dsh plugin --profile web add "link:/实际路径/业务插件"` 安装。
2. 在插件的 `apply` 中用 `ctx.inject(['weixinChannel'], callback)` 挂载可选接入。服务可用时 Cordis 调用该回调，业务插件的原生功能可以独立挂载。
3. 在回调里调用一次 `registerConsumer()`，再对每个业务入口调用 `registerCapability()`，从返回值取得 `targetId` 和 `inbox`。
4. 对该 `targetId` 调用 `requestAccess()`。它返回申请 ID。用户在 **DSH Web → 微信 ClawBot → 连接 → 通道授权** 找到申请并批准。
5. 使用 `consumer.getAccess()` 按申请 ID 查询状态。获批后，通道在领取、回复和实际发送时仍会校验当前授权。

如果回调触发时还没扫码，申请会抛出 `owner_unbound`。可以在业务插件设置页提供重试，或像下面的示例一样低频重试。重复提交同一范围的申请会返回已有记录，用户已拒绝或撤回时，也会保留其决定。

| 权限 | 何时申请 |
| --- | --- |
| `inbound.auto` | 让 SuperAgent 把自然语言请求分派到该能力。 |
| `inbound.explicit` | 只在被明确点名时接收请求。当前匹配完整能力名称，或插件登记的完整 `/alias`。 |
| `interaction.reply` | 在收到请求的同一业务会话中回复或追问。回传文件时同时声明 `repliesWith: ['text', 'file']`。 |
| `send.text` | 在后台任务结束等场景，主动向扫码账号发文字。 |
| `send.file` | 主动向扫码账号发文件。 |

推荐把实际需要的权限放进**同一份带 `targetId` 的申请**。例如任务看板和定时任务都申请 `['inbound.auto', 'interaction.reply', 'send.text']`，用户批准一次即可在该能力上收发。如果插件只负责后台推送，可以用不带 `targetId` 的申请登记发送权限；发送时也使用对应的范围。

通道会按插件安装身份、当前微信绑定、能力和版本检查授权。换绑、改动登记的能力描述或版本后，按当下的范围重新申请。增加发送权限会产生新范围，需由用户批准。通道授权允许消息交互，创建、修改、执行和删除等业务操作仍按业务插件已有的权限及确认流程处理。 [授权实现](../src/channel/service.ts) · [授权状态与权限类型](../src/channel/access-view.ts)

### 怎样写能力描述

给 `description` 写清楚插件处理哪类用户请求、有哪些动作，以及任务范围。为不同动作写出真实的用户例句，让 SuperAgent 能区分查询、执行和追问。比如「看板上有什么待验收」和「每天中午汇总新闻」应归属不同能力。会话继续时，插件可按 `conversationId` 读取自己的业务上下文。 `capabilityId` 用稳定的 ASCII 标识，例如 `taskboard`，以小写字母开头，可含数字和连字符，最长 32 个字符。

`title` 和 `description` 用于授权展示和路由判断。把系统提示词、凭据、业务数据及工作区内容放在自己的执行侧。当前第三方收件箱接收文本；文件回传使用 `file: { name, bytes }`，一次可附一个文件。 [能力登记与路由](../src/channel/service.ts) · [路由决策](../src/channel/inbound.ts)

## 3. 最小 Host 接入样本

下面是可编译的 Host 入口 `index.ts`。它登记一个连通性检查能力，用一份授权申请覆盖收件、回信和主动文字发送。入站样本只回复检查结果；第 5 节演示怎样把后台结果接到主动发送。

```ts
import type { Context } from '@deepseek-ai/cordis'
import type { WeixinChannel } from 'dsh-weixin/channel'

export function apply(ctx: Context): void {
  ctx.inject(['weixinChannel'], scope => {
    const channel = scope.get('weixinChannel')
    if (channel) attachWeixin(scope, channel)
  })
}

function attachWeixin(ctx: Context, channel: WeixinChannel): void {
  const consumer = channel.registerConsumer({
    title: '项目服务示例',
    version: '1',
  })
  const { targetId, inbox } = consumer.registerCapability({
    capabilityId: 'project-service-status',
    title: '检查项目服务',
    description: '检查项目插件是否能够从微信接收并回复消息。',
    examples: ['检查一下项目服务的微信连接'],
    repliesWith: ['text'],
  })

  function requestAccess(): void {
    try {
      consumer.requestAccess({
        targetId,
        permissions: ['inbound.auto', 'interaction.reply', 'send.text'],
      })
    } catch (error) {
      if ((error as { code?: string }).code !== 'owner_unbound') {
        ctx.logger.warn('Project service could not request Weixin access')
      }
    }
  }

  let stopped = false
  let draining: Promise<void> | undefined

  async function drain(): Promise<void> {
    while (!stopped) {
      const claim = await inbox.claimNext()
      if (!claim) return

      try {
        const receipt = await claim.reply({
          text: '项目服务已收到微信请求。',
          idempotencyKey: 'project-service-status',
        })

        if (receipt.status === 'queued' || receipt.status === 'in_flight') {
          await inbox.release(claim.claimToken)
          return
        }
        if (receipt.status !== 'accepted') {
          ctx.logger.warn('Project service reply ended with %s', receipt.status)
        }
        await inbox.ack(claim.claimToken)
      } catch {
        await inbox.release(claim.claimToken).catch(() => {})
        throw new Error('Project service could not finish a Weixin request')
      }
    }
  }

  function wake(): void {
    if (stopped || draining) return
    draining = drain().catch(() => {
      if (!stopped) ctx.logger.warn('Project service Weixin inbox processing failed')
    }).finally(() => { draining = undefined })
  }

  const unsubscribe = inbox.onAvailable(wake)
  const timer = setInterval(requestAccess, 30_000)
  timer.unref()

  ctx.effect(() => async () => {
    stopped = true
    clearInterval(timer)
    unsubscribe()
    await draining
  })

  requestAccess()
  wake()
}
```

这个示例是只读检查。业务插件在执行写操作时，应把处理结果和 `requestId` 存入自己的持久化记录，再决定何时确认收件。示例对已结束的发送状态写日志并确认收件；需要人工跟进的业务，应将失败的投递回执关联到任务。

使用 TypeScript 时，将微信插件构建加入业务项目的开发依赖以解析 `dsh-weixin/channel`。运行时安装微信插件后通过 Cordis 取得服务。`import type` 不会加载另一份微信插件。示例插件的包入口和 bundle 挂载方式可参考仓库里的周报。 [周报插件的包清单](../examples/weekly-report/package.json) · [bundle 挂载样本](../examples/weekly-report/cordis.patch.yml)

## 4. 如何领取消息、续聊和确认写操作

```mermaid
sequenceDiagram
    participant U as 用户
    participant W as 微信通道
    participant P as 业务插件
    P->>W: 登记能力并提交一份收发申请
    U->>W: 在 DSH Web 批准
    U->>W: 在微信发送请求
    W->>W: SuperAgent 分派并持久化入箱
    W-->>P: onAvailable
    P->>W: claimNext
    W-->>P: requestId、conversationId、claimToken
    P->>W: 回复或登记一个待答问题
    W-->>U: 回传消息
    W-->>P: 投递回执或 waitId
    P->>W: ack
    U->>W: 回复待答问题
    W-->>P: onAvailable
    P->>W: claimNext
    W-->>P: 新的领取请求附带原 waitId
```

- `onAvailable()` 只提示有消息可领。收到提示后循环调用 `claimNext()`，直到返回 `undefined`。插件启动时也可以主动领取。通道按业务会话控制顺序，同一会话的队首仍待确认时，后续消息需要等待；其他会话可以独立消费。
- `claimToken` 代表本次领取的租约，只用于 `ack()` 和 `release()`。当前实现的租约为 60 秒。重领得到新的租约，`requestId` 保持稳定。短暂失败可以 `release()`，通道会退避后重新提供。耗时工作应先把接收记录和后台任务一起持久化，确认收件后再执行，完成时使用主动推送。
- `conversationId` 用于关联这一条业务对话。`requestId` 用于业务操作去重，比如把它存成任务写入的唯一键。发送幂等键只能保护微信投递，业务插件还需处理自己的写入重试。
- `claim.reply({ text, idempotencyKey })` 回复这条请求。重领时沿用相同正文和幂等键。同一收件请求可以用不同的稳定键回复多个不同的业务结果。
- `claim.requestReply({ taskLabel, text, expectedAnswers, stateRef, expiresAt })` 登记一个待答问题，返回 `waitId` 和状态。登记成功后确认当前收件，等待用户回复作为**新收件请求**进入同一会话。通道在续接待答问题时会附上 `waitId` 和 `stateRef`。`expectedAnswers` 给路由器提供线索，业务插件仍需自己验证确认内容。

为了在微信确认写操作，可以采用任务看板的模式：

1. 模型提出候选变更。插件解析参数，从任务库读取真实记录，保存待执行参数和该记录的版本，然后给用户展示预览。
2. 调用 `requestReply()`，把业务预览 ID 写入 `stateRef`，记录通道返回的 `waitId`，并保存原 `conversationId`。给确认动作设置有效期。
3. 新请求进入收件箱时，核对 `waitId`、`conversationId`、预览 ID、有效期及用户实际回复。提交前调用 `claim.assertCurrent()`，在业务写入时同时校验记录版本，并用确认消息的 `requestId` 去重。

上述确认模式允许模型理解用户的意图，同时让插件执行事先确认过的真实操作。若原生业务 API 支持排队，在其真正开始写入的位置复查授权与版本。 [收件箱公开契约](../src/channel/contract.ts) · [领取与回复实现](../src/channel/inbox.ts)

## 5. 后台完成时主动推送

当结果由 Web 手动执行、定时触发或后台流程产生时，持有该能力的 `ConsumerHandle` 即可调用 `sendToOwner()`。发生业务请求时的同步回复继续走 `claim.reply()`。主动推送指向当前绑定的扫码账号，接口接收 `targetId` 来限定使用哪项授权。

下面的函数可放在业务插件的完成事件或待发送任务里使用。调用前，把已经完成的业务结果持久化，并把用于发送的正文固定下来；同一条业务结果重试时使用原来的参数。

```ts
import { createHash } from 'node:crypto'
import type { ConsumerHandle, DeliveryReceipt } from 'dsh-weixin/channel'

export function sendCompletedResult(
  consumer: ConsumerHandle,
  targetId: string,
  result: { source: string; runId: string; text: string },
): DeliveryReceipt {
  const key = createHash('sha256')
    .update(JSON.stringify([targetId, result.source, result.runId]))
    .digest('hex')
  return consumer.sendToOwner({
    targetId,
    text: result.text,
    idempotencyKey: `completed:${key}`,
    retryIfUnsent: true,
  })
}
```

`sendToOwner()` 同步返回投递回执。若状态为 `queued` 或 `in_flight`，把 `deliveryId` 存入业务记录，再用 `consumer.getDelivery(deliveryId)` 查询。首次绑定后，用户可先在微信给 ClawBot 发一条消息，提供主动发送所需的私聊上下文。

| 回执状态 | 业务侧处理 |
| --- | --- |
| `queued`、`in_flight` | 等待并查询回执，保留原投递 ID。 |
| `accepted` | 微信接口已接收全部消息，可以结束发送流程。 |
| `blocked` | 排查授权、绑定和私聊上下文。排除问题后，主动发送可使用相同正文、范围和幂等键，设置 `retryIfUnsent: true`。通道只重试确认尚未发送的消息。 |
| `partial`、`unknown` | 保存回执并安排核对。换新幂等键重发可能造成重复消息。 |

幂等键最长 128 个字符，同一键提交不同正文或文件会产生冲突。当前文字投递上限为 6000 个 Unicode 字符，每 2000 字符拆一条消息。文件上限为 16 MiB。建议把结果整理成一条易读的摘要，保留主要结论、产物名称及来源链接。异步发送记录应保存它当时的授权范围，换绑后需要重新核对归属。 [发送与回执实现](../src/channel/delivery.ts)

## 6. 两个实际接入样本

### 任务看板

`dsh-taskboard-cloader` 的微信入口在 `src/host/weixin.ts`。它以 `taskboard-read` 为稳定能力 ID，展示为「管理任务看板」，在同一申请中登记自动收件、回复和主动发文字。

- **接收与写入。** 业务模型根据看板会话上下文选择查询、修改或执行。任务写入及启动需要微信确认。「移到进行中」更新卡片状态。「开始执行」走与 DSH Web「立即执行」相同的原生执行服务，并创建运行记录。
- **发送结果。** `src/host/weixin-notifications.ts` 从看板账本读取已成功结束的执行，按 `executionId` 持久化通知和投递回执。文案优先用这一轮的结构化执行报告，附产物名称和摘要。若回退到交接评论，只取该执行会话和时间段内的相关评论。

接入点是**业务账本里的真实完成事件**。从 Web 启动、从微信启动和看板定时触发的任务可复用这一条结果通知链路。

下面摘取了发送前的结果选择逻辑。业务侧将返回值存入待发送记录，再传给第 5 节的发送函数。

```ts
type TaskExecution = {
  id: string
  outcome: 'running' | 'succeeded' | 'failed' | 'cancelled'
  sessionId?: string
  endedAt?: number
  report?: { summary: string }
}

export function taskboardResult(title: string, execution: TaskExecution) {
  if (execution.outcome !== 'succeeded' || !execution.sessionId || execution.endedAt === undefined) return

  const summary = execution.report?.summary.trim()
    || '本轮执行已结束，可在 DSH 任务看板查看详情。'
  return { source: 'taskboard', runId: execution.id, text: `「${title}」执行完成\n\n${summary}` }
}
```

### DSH 自动化任务

`dsh-schedule-weixin` 在 `index.ts` 挂载原生 Schedule 服务，再由 `src/plugin.ts` 注入微信通道。它以 `schedule-read` 为稳定能力 ID，展示为「管理 DSH 定时任务」，同样用一份申请覆盖收件、回复和发文字。

- **接收与管理。** 微信查询、创建、修改、暂停、恢复和删除调用原生 Schedule 服务。变更确认保存在适配器侧，任务数据和调度继续由原生 Schedule 服务管理。
- **发送结果。** `src/notifications.ts` 从 Schedule 投递记录读出 `targetSessionId` 和 `messageId`。`src/turn-results.ts` 从 Session 持久化日志找到这条消息所在的轮次，等同一轮出现 `turn/end` 后提取该轮结果。交付到会话只表示已进入执行入口。两个定时任务复用同一个会话时，仍可凭原生消息 ID 分开统计。如果原生调度把多个触发合成同一条消息，微信也合成一条通知。

接入点是**原生调度记录与真正结束的 Session 轮次**。消息回传要关联到这一次触发，才能在同一个 Session 的多轮执行中拿到正确结果。

下面的样本展示如何消费这个关联结果。`turn` 是从 Session 日志匹配出的已结束轮次；查不到该轮的结束记录时，先继续等待。

```ts
type ScheduleReceipt = { targetSessionId: string; messageId: string }
type SettledTurn = { sessionId: string; inputMessageId: string; reason: string; text?: string }

export function scheduleResult(title: string, receipt: ScheduleReceipt, turn?: SettledTurn) {
  if (!turn || turn.sessionId !== receipt.targetSessionId || turn.inputMessageId !== receipt.messageId) return

  const summary = turn.reason === 'completed'
    ? turn.text?.trim() || '本轮已结束，可在 DSH 会话查看运行记录。'
    : '本轮未完整结束，可在 DSH 会话查看状态。'
  return {
    source: 'schedule',
    runId: JSON.stringify([receipt.targetSessionId, receipt.messageId]),
    text: `「${title}」本轮执行结果\n\n${summary}`,
  }
}
```

上述两个样本的路径是各自插件内的源码位置。本仓库还提供可独立安装的业务周报示例，包含收件、追问并生成 Markdown 附件的完整接入。 [业务周报示例](../examples/weekly-report/README.zh_CN.md)

## 7. 联调清单

| 场景 | 预期 |
| --- | --- |
| 加载插件并绑定微信 | 「通道授权」出现业务能力申请，收发动作显示在同一项里。 |
| 尚未批准或已撤回 | 通道不再向该能力交付新请求或接受主动发送。 |
| 暂停消费者或重启 | 已入箱请求可重领，业务侧用相同 `requestId` 保证操作只应用一次。 |
| 同一私聊交替问两个业务 | 「消息记录」可分别看到路由决定和目标会话，追问只续接相关业务。 |
| 提案需要确认 | 用户确认前看不到原生写入；过期确认、无效版本和不匹配的 `waitId` 无法提交变更。 |
| 启动后台任务 | 原生任务完成后才主动回传。授权仍有效时，同一执行使用相同的幂等键。 |
| 出站报错或重启 | 在「微信 ClawBot → 消息记录」查看来源、正文和回执。失败或未知的投递不会被当成微信已接收。 |
