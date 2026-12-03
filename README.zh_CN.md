# dsh-weixin 开发说明

宿主基线为 DSH 0.2.3-alpha.2 和 Node.js 24.22.3。安装和配置见[用户说明](README.md)。

```sh
npm ci
npm run typecheck
npm run build
npm pack
```

安装 `.tgz` 无需源码构建。开发时还可运行 `dsh plugin --profile web add /absolute/path/to/dsh-weixin` 链接构建后的源码目录。

## 模块

- `src/ilink.ts` 和 `src/media.ts` 处理微信绑定、长轮询、CDN 加密传输和消息发送。参考腾讯 [ClawBot 协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md)。微信协议版本为 3.0.0，DSH 插件版本使用后缀标识。
- `src/attachments.ts` 把附件转为 DSH 持久引用，复用微信语音转写并内联可读的短文本附件。单条消息最多处理 8 个媒体项，下载总额限制为 24 MiB。
- `src/chat.ts` 按 ClawBot 账号和私聊发送者保存会话映射，与 DSH 已认领的输入关联回复。常规桌面续聊不会自动回传，显式启用的定时推送只识别绑定本人会话的 `schedule` 来源。定时任务复用插件管理的受限会话，撤权后不能通过标准 Web 会话恢复途径激活该会话。
- `src/tools.ts` 注册会话内工具。普通私聊只能发基于对话生成的文本文件。启用本人交互和专用工作目录后，才提供受限的文件工具，宿主每次操作都通过 DSH 审批服务请求授权。
- `src/owner.ts` 把归属匹配的审批和提问通过一次性指令转发到绑定本人私聊，并校验回复结构。取消、超时和解绑会清理等待中的请求。
- `src/plugin.ts` 和 `src/client.tsx` 提供已认证的 DSH 设置入口。远程授权核对本次扫码凭据和宿主配置的摘要。手动推送只能发到当前绑定本人最近的私聊上下文。浏览器不能通过接口指定收件人，也不会获得绑定令牌或 iLink 上下文。

## 兼容与恢复

绑定凭据位于 `dsh-weixin/ilink-bot`。后端按 ClawBot 账号保存消息游标、去重和会话映射，推送上下文还与绑定身份和凭据匹配。旧版绑定没有本人身份时保留普通私聊能力，重新扫码后才能启用本人授权功能。先前使用的全局会话映射不再读取，旧对话仍可在 DSH 里查看。

消息游标和 Agent 会话分别写入持久化存储。异常退出后，可能需要在微信重发正在处理的消息。iLink 投递、CDN 和主动推送上下文的可用期由微信服务端决定。
