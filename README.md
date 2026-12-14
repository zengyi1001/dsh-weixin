> **历史归档**　本分支保留旧版独立界面、多账号、收件箱和路由实现。下文的安装示例属于旧版，若要复现本归档，请把安装地址中的 `#master` 换成 `#archive/legacy-channel-0.2`。当前 DSH 原生 IM 版本见 [master](https://github.com/zengyi1001/dsh-weixin/tree/master)。

# 微信 ClawBot for DeepSeek Harness

在微信里给电脑上的 DeepSeek Harness（DSH）发消息，把文字回复、文档和定时任务结果收回微信。

## 安装和连接

安装兼容声明包含 **DSH 0.2.1-rc.5**、**0.2.2-rc.5** 和 **0.2.3-alpha.2**。`0.2.1-rc.5` 的工具列表不会按本轮权限隐藏工具，执行时仍会校验授权。桌面端打开「插件 → 添加插件」，粘贴 `github:zengyi1001/dsh-weixin#master`，安装后按提示重启。

使用标准 `web` profile 时，安装 Node.js 24.22.3 并运行：

```sh
dsh --profile web --dump-default-config >/dev/null
dsh plugin --profile web add 'github:zengyi1001/dsh-weixin#master'
dsh --profile web --no-open
```

Web 用户打开 DSH 打印的地址。配置可用模型后，在左侧边栏进入「微信 ClawBot」，未绑定时页面会自动显示二维码。每次重新进入页面时，尚未扫码的二维码会自动换新；页面停留期间不会因状态轮询更换二维码，也可点「刷新二维码」手动更新。若已扫码或正在输入手机微信显示的数字，离开后再进入会继续当前绑定流程。绑定后，页面显示连接状态和机器人 ID。确认解除绑定后，页面会生成新的二维码。

如需在终端扫码，用 `DSH_WEIXIN_TERMINAL_BIND=1 dsh --profile web --no-open` 启动。绑定凭据保存在 DSH 凭据服务中，重启可复用。「解除绑定」会停止插件收发并清除本机绑定凭据。如需撤销微信侧授权，在微信内解除连接。

## 微信角色

「微信 ClawBot」页面提供「连接」和「消息记录」两个标签。已有角色继续使用各自保存的提示词、模型和推理强度。

在微信私聊中也可以发送指令：

| 指令 | 作用 |
| --- | --- |
| `/roles` | 列出可用角色，并标记当前角色 |
| `/role` | 查看当前角色 |
| `/use 写作` | 将当前私聊切换到名为「写作」的角色 |

每个私聊会记住自己的当前角色。每个角色在同一私聊中都有独立的会话历史，切回来时会接续之前的对话。早期版本的单角色配置和会话归入内置「默认」角色。

已配置角色的微信文本回复会以单独一行「角色名」开头。

## 微信私聊、附件和文档

- 按发送者建立独立 DSH 会话，继续使用微信 iLink 投递的私聊消息，无需配置发送者白名单。
- 生成回复时尝试显示微信「正在输入」状态，回合结束后发出完整文字。原生逐字流式更新尚无已验证的微信接口。
- 支持接收图片、语音、文件和视频，每件附件上限 16 MiB。图片作为 DSH 图片附件保存，能否看图取决于当前模型。微信回传的语音转写直接进入对话，原始音频仍保存。文本类小文件可直接进入模型上下文，其他文件和视频作为 DSH 附件保留。
- 可以让 DSH 把新写的文本、Markdown、CSV 或 JSON 整理成文件发回微信。普通会话无法读取宿主机文件。打开远程工作目录功能后，扫码本人可通过一次性审批接收目录内已有文件。

## 已授权的远程操作

已授权的绑定可继续使用远程提问、审批和定时结果回传。以下是宿主侧配置示例。授权与当前绑定及配置关联，解绑、重绑或更改配置会使旧授权失效。普通私聊扫码后即可使用。

```yaml
- id: weixin
  config:
    ownerInteractions: true
    ownerScheduledPush: true
    ownerWorkspace: /absolute/path/to/a/dedicated/workspace
```

| 配置 | 启用后的行为 |
| --- | --- |
| `ownerInteractions` | 微信本人会话可通过 DSH 提问接口等待答案。工作目录文件操作遵循 DSH 审批政策。 |
| `ownerScheduledPush` | 向本人回传定时任务结果。同时开启 `ownerInteractions` 后，可请 ClawBot 创建一次性或周期任务，并从 DSH「自动化任务」管理。 |
| `ownerWorkspace` | 可选的专用目录。配置后可审批读取文本、创建新文本文件和发回目录内文件。 |

在微信处理请求时，按提示回复 `/approve <一次性编号>`、`/deny <一次性编号>` 或 `/answer <一次性编号> <JSON 数组>`。编号在两分钟后失效，撤销授权、断开连接或中止回合也会撤销待处理请求。`ownerInteractions` 和 `ownerScheduledPush` 默认关闭。

插件用于微信私聊。文字会发送给 DSH 中配置的模型提供方，会话存储和共享沿用宿主设置。

## 开发与合作

第三方插件可参考[微信通道接入指南](docs/weixin-channel-integration.md)，了解如何申请收发授权、接入收件箱和回传结果。指南包含任务看板和自动化任务样本。

构建和协议边界见[开发说明](README.zh_CN.md)。送审范围、联调清单与合作配置见[合作送审说明](docs/partner-review.md)。
