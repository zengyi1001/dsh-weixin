# 业务周报

业务周报是一个独立的 DSH 插件。Web 和微信共用同一份报告记录，均可生成本周或上周的 Markdown 周报。报告中的销售、产品和官网数字为演示数据。

## 安装

在 `dsh-weixin` 仓库根目录安装构建依赖、构建周报前端，再安装到 `web` profile：

```sh
npm ci
npm --prefix examples/weekly-report run build
dsh plugin --profile web add "link:$(pwd)/examples/weekly-report"
```

重启 DSH Web 后，左侧会显示「业务周报」。升级旧版时，如果此前在 profile 的补丁中手动插入了 `dsh-weekly-report-example`，请先移除该条手动挂载，保留同名插件的包安装。插件的 bundle 会自动挂载它。

## Web 使用

在「业务周报」选择周期并生成报告。可以在页面预览、下载 Markdown，或打开之前在 Web 和微信生成的周报。Web 入口可独立使用。

## 微信使用

安装并绑定微信 ClawBot 后，在「微信 ClawBot → 连接 → 通道授权」批准「每周业务报告示例」。发送「生成一份每周业务报告」，收到追问后回复「本周」或「上周」，即可收到 Markdown 附件。

报告保存在 DSH 数据目录的 `weekly-report-demo/` 下。微信回传以收件箱请求 ID 和所选周期生成幂等键，重试时沿用相同的文件名。
