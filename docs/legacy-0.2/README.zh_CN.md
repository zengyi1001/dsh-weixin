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
- `src/channel/agent-tools.ts` 把业务插件登记的工具按授权挂载到当前微信 Agent 会话。工具展示和执行阶段分别检查权限。
- `src/tools.ts` 注册会话内的文档和本人交互工具。启用本人交互和专用工作目录后，可申请使用受限的文件工具。
- `src/owner.ts` 把归属匹配的审批和提问通过一次性指令转发到绑定本人私聊，并校验回复结构。取消、超时和解绑会清理等待中的请求。
- `src/plugin.ts` 和 `src/client.tsx` 提供已认证的 DSH 左侧「微信 ClawBot」页面，用于扫码、按手机提示输入数字、查看绑定信息和解绑。绑定时可能需要输入手机微信显示的数字。宿主保留推送及远程授权接口。远程授权核对本次扫码凭据和宿主配置的摘要，推送只能发到当前绑定本人最近的私聊上下文。

## 模式和工具授权

普通模式复用 DSH Agent 会话。独占模式将消息投递到指定插件的会话收件箱。主动推送权限独立于工具调用，按当前微信绑定保存。 [微信通道模式与权限设计](docs/weixin-channel-modes-design.md)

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

业务插件依需要登记 Agent 工具、申请独占收件或发送主动推送。普通模式下，业务插件登记的工具默认供微信独立会话调用，主动推送权限可在选定账号的「插件授权」中配置。独占模式下，只有指定插件能接收和发送。 [第三方接入指南](docs/weixin-channel-integration.md)


在 DSH Web 的「微信 ClawBot → 消息记录」可以按时间查看收发消息，也可以切换到「按业务」，在顶部选择微信 ClawBot 或业务插件，搜索该业务的历史消息，展开会话或查看主动推送。消息详情展示发送来源、入站路由决定、目标会话、关联回复和附件名称。能从已有路由和回执确认归属的历史记录会归入对应业务，其余归入「归属未知」。发送状态以微信接口回执为准。

## 兼容与恢复

微信会话使用 DSH 数据目录下的 `weixin/workspace` 作为独立工作目录，因此官方 DSH Web 可以读取历史。旧版会话没有工作目录。插件下次处理该会话时，会通过 DSH 的会话分支接口将历史复制到新会话，再更新微信端使用的会话 ID。原始记录会保留，在 Web 中应打开迁移后的会话。

绑定凭据位于 `dsh-weixin/ilink-bot`。后端按 ClawBot 账号保存消息游标、去重和会话映射，推送上下文还与绑定身份和凭据匹配。旧版绑定没有本人身份时保留普通私聊能力，重新扫码后才能启用本人授权功能。先前使用的全局会话映射不再读取，旧对话仍可在 DSH 里查看。

消息游标和 Agent 会话分别写入持久化存储。异常退出后，可能需要在微信重发正在处理的消息。iLink 投递、CDN 和主动推送上下文的可用期由微信服务端决定。
