# DSH-Weixin 开发说明

本版本针对 DSH 0.3.0-rc.1 的实验性 IM 接口开发。最低要求为 Node.js 22.13.0，建议使用 Node.js 24。请在仓库根目录执行以下检查。

```sh
npm ci
npm run typecheck
npm test
npm pack --dry-run
```

`npm test` 先构建，再使用本地模拟的 iLink 接口测试真实 Satori 适配器。新入口为 `index.ts`，构建结果在 `lib/im`。发布包只包含新入口依赖的代码。旧版独立界面、会话收件箱、业务插件示例和测试已移至[旧版通道归档分支](https://github.com/zengyi1001/dsh-weixin/tree/archive/legacy-channel-0.2)。

- `src/im/platform.ts` 向 IM Connector 注册微信，处理扫码、数字验证和凭据匹配。
- `src/im/adapter.ts` 将私聊交给 Satori，并将 Agent 的文字和附件发送到绑定微信。DSH 负责会话、调度和通用 IM 工具。
- `src/im/migrate.ts` 按需导入当前 profile 的旧账号。旧数据库只读，原有角色、收件箱、指定会话及其历史不参与新会话。
- `src/im/activity.ts` 根据 DSH 的 `im/activity` 仅为匹配的可写微信会话更新输入状态。命令、审批和任务输出由 DSH 处理。
- `src/im/journal.ts` 与 `src/im/delivery.ts` 保存交付前的消息和游标，按需合并，交付后由 DSH 调度。
- `src/im/media.ts` 和 `src/im/resources.ts` 负责媒体转换和临时资源，`src/im/text.ts` 负责分段和引用。

[能力对照与桌面验收](docs/weixin-im-parity.md)

## 导入本机已有账号

仅适用于已在当前 profile 完成绑定的多账号版本。停止旧实例，备份该 profile 的数据。在其 `dsh-weixin` 目录下新建 `import-im.json`，按本机实际配置填写以下字段。该文件对本次导入的所有微信机器人使用同一套预设，但每个机器人分配独立会话。

```json
{
  "agentPreset": "standard",
  "provider": "deepseek-account",
  "model": "deepseek-flash",
  "cwd": "/absolute/path/to/workspace"
}
```

启动后，插件校验原绑定标识，导入账号及轮询进度，保留名称和启停状态。已有相同微信机器人 ID 的记录会跳过。导入成功后文件改名为 `import-im.json.done`，后续删除机器人不会触发重新导入。旧凭据仍保留在原凭据库，若需彻底撤销旧连接，请在微信端解除授权。

## 交付边界

每个机器人使用独立的 SQLite 队列。普通消息、引用和命令按接收顺序交付。独立斜杠命令不参与合并，仍需等待前面的消息完成交付。插件将命令交给 DSH 解析。

| 阶段 | 插件行为 |
| --- | --- |
| 收到微信消息 | 在同一事务中写入待交付消息和轮询游标。重启后按原接收时间恢复等待。 |
| 准备交付 | 固定批次和事件 ID。`receive()` 抛错时，约 2 秒后使用相同事件 ID 重试。 |
| `receive()` 正常返回 | 将批次标为 `done` 并清空待交付正文。该状态只表示适配器完成交接，无法据此判断 Agent 是否执行或微信是否收到回复。 |

DSH 负责 IM 历史、Agent 会话、命令和运行中干预。排查 `/new` 时，分别检查会话 ID 和新会话的工具调用记录。插件清空队列正文不会删除 DSH 的 IM 历史。

## 发布检查

1. 核对 `package.json` 中的宿主版本与实际验收版本，按本文开头的命令检查构建、测试和打包清单。确认 `lib/im` 中没有已移除模块的旧构建产物。
2. 运行 `npm pack` 生成安装包。在隔离 profile 安装对应版本的 IM Bundle 和候选包。关闭其他使用同一微信绑定的实例，按[桌面验收步骤](docs/weixin-im-parity.md#桌面验收)复测。
3. 将 `dev` 合入 `main` 并推送后，用 `github:zengyi1001/dsh-weixin` 从默认分支重新安装，核对版本、机器人入口和消息收发。不要用本地链接安装的结果代替远端安装检查。
