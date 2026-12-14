# DSH-Weixin 开发说明

本版本针对 DSH 0.3.0-rc.1 的实验性 IM 接口开发。建议使用 Node.js 24。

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
- `src/im/activity.ts` 处理输入状态、工具进度和诊断指令，`src/im/approval.ts` 处理限时审批。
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

## 收件与发布检查

`src/im/journal.ts` 使用 Node 内置 SQLite 事务保存游标、原始消息、批次标识与临时资源索引。`src/im/delivery.ts` 分开处理普通消息和优先控制指令。Adapter 依赖 DSH 0.3.0-rc.1 的 IM 收件回执与运行状态，升级宿主时需复核这些接口。

使用 Node.js 24 执行以下命令生成可安装包。先在隔离 profile 安装同版本的 IM Bundle，关闭其他使用同一微信绑定的实例后再进行真机验收。

```sh
npm ci
npm run typecheck
npm test
npm pack
```
