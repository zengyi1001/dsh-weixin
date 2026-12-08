# dsh-weixin 开发说明

开发环境使用 DSH 0.2.3-alpha.2 的类型和 Node.js 24.22.3。安装和支持的宿主版本见[用户说明](README.md)。

```sh
npm ci
npm run typecheck
npm run build
node --test test/*.test.mjs
npm pack
```

Git 安装使用仓库中提交的 `lib/`。修改源码后运行 `npm run build`，将生成的 `lib/` 与源码一并提交。开发时可以运行 `dsh plugin --profile web add /absolute/path/to/dsh-weixin` 链接构建后的目录。

## 模块

- `src/ilink.ts` 和 `src/media.ts` 处理微信绑定、长轮询、CDN 加密传输和消息发送。参考腾讯 [ClawBot 协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md)。微信协议版本为 3.0.0，DSH 插件版本使用后缀标识。
- `src/attachments.ts` 把附件转为 DSH 持久引用，复用微信语音转写并内联可读的短文本附件。单条消息最多处理 8 个媒体项，下载总额限制为 24 MiB。
- `src/chat.ts` 按 ClawBot 账号和私聊发送者保存会话映射，将 DSH 已认领的输入与对应的微信回复关联。常规桌面续聊不会回传到微信。定时推送只在已授权的本人会话中回传 `schedule` 来源的结果。
- `src/settings.ts` 保存角色 ID、提示词、模型、工具设置和每个私聊的当前角色。默认角色沿用旧会话映射，其余角色按私聊和角色 ID 分开保存。定时任务沿用创建任务时的会话。
- `src/prompt-polish.ts` 单独调用所选模型生成提示词建议。润色请求只用角色名和提示词草稿，建议由用户采用并保存后才会生效。
- `src/role-attribution.ts` 统一生成微信文本回复的角色署名和 Web 中的回复预览。长消息拆成多条，每条都有署名。
- `src/tools.ts` 注册会话内工具。其他联系人可接收基于对话生成的文本文件。绑定本人可使用角色已启用的在线工具。启用本人交互和专用工作目录后，还可申请使用受限的文件工具。
- `src/owner.ts` 把归属匹配的审批和提问通过一次性指令转发到绑定本人私聊，并校验回复结构。取消、超时和解绑会清理等待中的请求。
- `src/plugin.ts` 和 `src/client.tsx` 提供已认证的 DSH 左侧「微信 ClawBot」页面，用于扫码、按手机提示输入数字、查看绑定信息和解绑。绑定时可能需要输入手机微信显示的数字。宿主保留推送及远程授权接口。远程授权核对本次扫码凭据和宿主配置的摘要，推送只能发到当前绑定本人最近的私聊上下文。

## 微信角色工具

在 DSH Web 的「微信 ClawBot → 角色管理 → 工具」勾选实时天气或网页搜索，保存后对该角色的微信私聊生效。已有角色和新角色默认关闭在线工具。查询前，ClawBot 会在绑定微信账号的私聊中展示本次要发送的地名或搜索词，并请用户回复 `/approve <编号>` 或 `/deny <编号>`。

实时天气使用 Open-Meteo 的公开接口，结果包含查得的地名、当地时间和来源。其当前天气是模型估算数据。公开免费接口适用于非商业使用。 [天气数据说明](https://open-meteo.com/en/docs) · [服务使用条款](https://open-meteo.com/en/terms)

网页搜索使用 DSH 的搜索提供方，所需凭据在 DSH 网页搜索设置中配置。微信会话会提供 DSH 主机当前日期、时间和时区。

## 微信通道收件箱（dev）

第三方插件的能力登记、授权、收件和推送接口，以及任务看板和自动化任务的实接样本，见[微信通道第三方插件接入指南](docs/weixin-channel-integration.md)。

收件箱示例见[每周业务报告示例插件](examples/weekly-report/README.zh_CN.md)。Host 插件通过 `registerCapability()` 注册业务能力，再向微信通道提交 `inbound.auto` 和 `interaction.reply` 申请。获批后，微信按会话入箱。插件用 `inbox.onAvailable()` 接收可领取提示，用 `claimNext()` 领取消息，用 `ack()` 确认。启动时也可以主动领取。

原 `registerTarget()` 回调接口仍可用。下面是已有回调的接入方式。

其他 DSH Host 插件可以注入 `weixinChannel`，以自己的安装身份登记能力，向已绑定账号申请权限。扫码本人在 DSH Web 打开「微信 ClawBot → 连接 → 通道授权」后处理申请。

```ts
import type { Context } from '@deepseek-ai/cordis'
import type {} from 'dsh-weixin/channel'

export const inject = ['weixinChannel']

export function apply(ctx: Context) {
  const consumer = ctx.weixinChannel.registerConsumer({ title: '周报插件', version: '1' })
  const target = consumer.registerTarget({
    capabilityId: 'weekly-report',
    title: '生成周报',
    description: '整理当前项目的周报',
    examples: ['帮我整理本周周报'],
  }, async (request, interaction) => {
    await interaction.reply({ text: `已收到周报请求：${request.text}` })
  })

  try {
    consumer.requestAccess({
      targetId: target.targetId,
      permissions: ['inbound.explicit', 'inbound.auto', 'interaction.reply'],
    })
  } catch (error) {
    if ((error as { code?: string }).code !== 'owner_unbound') throw error
    // Retry from the consumer's settings after Weixin is linked.
  }
}
```

微信未绑定时，申请返回 `owner_unbound`，调用方可以在绑定后重新发起。业务插件可以在同一份能力申请中登记接收、回复和主动推送权限。主动推送时，`sendToOwner` 携带对应的 `targetId`，使用同一份授权向扫码绑定账号发消息。每条可路由的微信单聊消息进入内置 SuperAgent，由 DSH 默认模型结合近期上下文、授权候选、业务追问和路由澄清作出决定。通道授权页面可查看近期的路由决定。 [微信通道设计](docs/weixin-channel-service-design.md) · [内置 SuperAgent 设计](docs/weixin-superagent-design.md)

在 DSH Web 的「微信 ClawBot → 消息记录」可以筛选当前绑定的收发消息、查看业务插件或 ClawBot 角色等发送来源，以及入站的路由决定、目标会话和关联回复。附件展示文件名或类型。历史数据会补录现有的路由结果和发送回执，早期未保存的正文会显示为未记录。发送状态以微信接口回执为准。

## 兼容与恢复

微信会话使用 DSH 数据目录下的 `weixin/workspace` 作为独立工作目录，因此官方 DSH Web 可以读取历史。旧版会话没有工作目录。插件下次处理该会话时，会通过 DSH 的会话分支接口将历史复制到新会话，再更新微信端使用的会话 ID。原始记录会保留，在 Web 中应打开迁移后的会话。

绑定凭据位于 `dsh-weixin/ilink-bot`。后端按 ClawBot 账号保存消息游标、去重和会话映射，推送上下文还与绑定身份和凭据匹配。旧版绑定没有本人身份时保留普通私聊能力，重新扫码后才能启用本人授权功能。先前使用的全局会话映射不再读取，旧对话仍可在 DSH 里查看。

消息游标和 Agent 会话分别写入持久化存储。异常退出后，可能需要在微信重发正在处理的消息。iLink 投递、CDN 和主动推送上下文的可用期由微信服务端决定。
