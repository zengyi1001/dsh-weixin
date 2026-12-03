# 微信 ClawBot for DeepSeek Harness

在微信里给电脑上的 DeepSeek Harness（DSH）发消息，把文字回复、文档和定时任务结果收回微信。

## 安装和连接

当前体验包面向 **DSH 0.2.3-alpha.2**。安装 Node.js 24.22.3 后，把体验包安装到标准 `web` profile：

```sh
dsh --profile web --dump-default-config >/dev/null
dsh plugin --profile web add /absolute/path/to/dsh-weixin-0.2.0.tgz
dsh --profile web --no-open
```

打开 DSH 打印的地址，配置可用模型，在「账号菜单 → 设置 → 微信 ClawBot」点「连接微信」，使用手机微信扫码。若手机要求验证码，在同一页输入即可。旧版绑定若缺少扫码账号身份，需解绑后重新扫码，方可使用主动推送和远程审批。

如需在终端扫码，用 `DSH_WEIXIN_TERMINAL_BIND=1 dsh --profile web --no-open` 启动。绑定凭据保存在 DSH 凭据服务中，重启可复用。「解除绑定」会停止插件收发并清除本机绑定凭据。如需撤销微信侧授权，在微信内解除连接。

## 微信私聊、附件和文档

- 按发送者建立独立 DSH 会话，继续使用微信 iLink 投递的私聊消息，无需配置发送者白名单。
- 生成回复时尝试显示微信「正在输入」状态，回合结束后发出完整文字。原生逐字流式更新尚无已验证的微信接口。
- 支持接收图片、语音、文件和视频，每件附件上限 16 MiB。图片作为 DSH 图片附件保存，能否看图取决于当前模型。微信回传的语音转写直接进入对话，原始音频仍保存。文本类小文件可直接进入模型上下文，其他文件和视频作为 DSH 附件保留。
- 可以让 DSH 把新写的文本、Markdown、CSV 或 JSON 整理成文件发回微信。普通会话无法读取宿主机文件。打开远程工作目录功能后，扫码本人可通过一次性审批接收目录内已有文件。
- 设置页支持给扫码本人发送文字、图片、MP4 和普通文件。可选 `.silk` 原始语音发送，需微信端联调确认；其它音频格式以文件发送。没有微信转写时，插件保留音频供查看。

## 主动推送、远程提问和审批

先用扫码账号给 ClawBot 发一条消息，再从 DSH 设置页发送推送。插件会复用该会话的 iLink 上下文；若上下文失效，需要在微信再发一条消息。

在 DSH profile 的 `cordis.patch.yml` 追加以下配置，然后重启 DSH。也可保存为独立文件并用 `dsh --profile web --patch /absolute/path/to/weixin-owner.patch.yml` 启动。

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

重启后，在 DSH 的微信 ClawBot 设置页点「授权微信远程操作」，将配置的权限授予当前扫码账号。解绑、重新扫码或更改远程配置后需要重新授权，可在同一页撤销授权。

在微信处理请求时，按提示回复 `/approve <一次性编号>`、`/deny <一次性编号>` 或 `/answer <一次性编号> <JSON 数组>`。编号在两分钟后失效，撤销授权、断开连接或中止回合也会撤销待处理请求。`ownerInteractions` 和 `ownerScheduledPush` 默认关闭。

插件用于微信私聊。文字会发送给 DSH 中配置的模型提供方，会话存储和共享沿用宿主设置。

## 开发与合作

构建和协议边界见[开发说明](README.zh_CN.md)。送审范围、联调清单与合作配置见[合作送审说明](docs/partner-review.md)。
