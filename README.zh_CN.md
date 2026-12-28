# DSH-Weixin 开发说明

开发依赖固定在 DSH 0.3.0-rc.2，持续集成同时回归测试 0.3.0-rc.1、0.3.0-rc.5 和 0.4.0-rc.1。最低要求为 Node.js 22.13.0，建议使用 Node.js 24。请在仓库根目录执行以下检查。

```sh
npm ci
npm run typecheck
npm test
npm pack --dry-run
```

`npm test` 先构建，再使用本地模拟的 iLink 接口测试真实 Satori 适配器。入口为 `index.ts`，构建结果在 `lib/im`。本地开发请从 [main](https://github.com/zengyi1001/dsh-weixin/tree/main) 或 `dev` 检出源码，构建后可用 `dsh plugin --profile web add "link:$PWD"` 加载。

- `src/im/platform.ts` 向 IM Connector 注册微信，处理扫码、数字验证和凭据匹配。
- `src/im/adapter.ts` 将私聊交给 Satori，并将 Agent 的文字和附件发送到绑定微信。DSH 负责会话、调度和通用 IM 工具。
- `src/im/migrate.ts` 按需导入当前 profile 的旧账号。旧数据库只读，原有角色、收件箱、指定会话及其历史不参与新会话。
- `src/im/activity.ts` 根据 DSH 的 `im/activity` 仅为匹配的可写微信会话更新输入状态。0.3 根据会话绑定判断可写性，0.4 在开始和续期前调用宿主的 `resolveChat`，仅在获准的输出目标与触发私聊一致时发送输入状态。命令、审批和任务输出由 DSH 处理。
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

## 构建与发布

1. 在 `dev` 完成开发并检查宿主版本。发布新版本前运行 `npm version patch --no-git-tag-version` 或按需指定版本，同时提交 `package.json` 和锁文件。源码分支忽略 `lib/`。
2. 推送 `dev` 后，[GitHub Actions](https://github.com/zengyi1001/dsh-weixin/actions) 会检查类型、构建、测试并核对安装包入口。可在本地构建后运行 `bash scripts/publish-runtime.sh --check` 检查打包结果。
3. 合入并推送 `main` 后，检查通过才会同时更新 `release` 和固定版本标签 `runtime-v<版本号>`。安装包保留运行依赖和 DSH 元数据，移除开发依赖及脚本。不要手工修改发布分支。同版本仅修改文档时跳过发布，运行文件发生变化时需升级版本号。
4. 在隔离环境启用对应版本的 IM Bundle，用 `github:zengyi1001/dsh-weixin#release` 验证安装。按[桌面验收步骤](docs/weixin-im-parity.md#桌面验收)复测，避免多个实例同时使用同一微信绑定。需要回退时可指定已发布的标签，例如 `github:zengyi1001/dsh-weixin#runtime-v0.3.1`。
