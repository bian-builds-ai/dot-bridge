# Dot Bridge · Windows v0.3.0-beta.1

[首个公开测试版说明](RELEASE.md) · Windows 用户包请从「从这里开始.html」进入。下文开发命令和 start.cmd 文件名适用于源码包，用户包对应「启动 Dot Bridge.cmd」。

用自己的电脑连接已有的 Dot。先用内置面板测试，连接外部聊天平台需要自己配置适配器。正式连接需要支持私人 Sites、插件与事件的账户以及本机 Codex 协助。托管可能产生费用，先查账户额度，成本不明就暂停。

**源码可用** · [MIT + NO CLAUDE（MITNC-1.0）](LICENSE) 对 Anthropic 等指定主体有限制。使用、修改和分发前请阅读完整许可。

本版仅完成本地离线回归。无黑窗启动的隔离原型经过本人体验，当前版本尚未完成真实站点与 Dot 的端到端复验。请勿共享凭据或使用敏感消息。

首次使用请完整解压，打开根目录的 [从这里开始.html](从这里开始.html)。演示指令请勿执行。正式启动需要 Node.js 24+。可选操作为双击「创建桌面快捷方式.cmd」，以后双击桌面 Dot Bridge 即可无黑窗启动。若脚本宿主不可用，请用 start.cmd。关闭网页后程序仍会运行，请用「退出面板」结束进程。快捷方式不覆盖同名文件。移动目录后，请先改名旧快捷方式再重新创建。控制中心沿用本机面板，仅显示当前回复。

**简体中文** · [English](README.en.md)　｜　[配置与接口](docs/guide.zh-CN.md) · [故障演练](examples/recovery.json) · [测试](test/)

**第一次使用**　Windows 需要 [Node.js 24 或更高版本](https://nodejs.org/)。完整解压后双击 [start.cmd](start.cmd)。首次启动会检查环境并打开本地引导页，已有设备配置时会打开面板。程序不会自动安装软件。首次部署需由有 Sites 权限的本机 Codex 协助。可选 [连接自己的 Dot](sites/README.md) 或 [开发私聊适配器](docs/sites.md)。不包含第三方 QQ 客户端。

![Dot Bridge · 两条消息合并，回信经确认后完成投递](docs/assets/cover.svg)

**两条私聊合成一次请求。如果回执丢了，还应不应该再发一遍？**

Dot Bridge 是一个用 Node.js 编写的通用私聊桥，提供离线模拟和可选的私有 Sites 连接器。你可以给队列注入故障，观察它何时查询已有结果、何时停止发送。适合调试聊天机器人和智能体的消息处理逻辑。

**C17 离线体验**　·　Node.js 24+　·　零第三方依赖　·　无需账号或密钥

只想检查环境时，在解压目录的 PowerShell 中运行 `.\start.cmd --check`。即使已有设备配置，也只执行本地模拟、检查和构建，不启动面板或浏览器。

遇到连接问题，先按 [Windows 恢复说明](sites/README.md) 核对原消息。维护者可查看[站点响应说明](docs/sites.md)和[脱敏验收模板](docs/acceptance.md)。

> 示例在内存中模拟收发，不连接真实 QQ、ChatGPT 或其他在线服务。项目与平台官方无隶属关系。

[V8 离线连接器](docs/v8.md) 支持可选 SQLite 文件存储。运行 `node examples/v8-offline.mjs` 可在内存中演练签名订阅和批次回写。

[本机 MCP HTTP 示例](docs/v8-http.md) 使用临时回环端口。全量测试需要本机回环权限。

[Windows 官方客户端本机验证](docs/d4-local.md)

[本机代理与隧道预检](docs/d3-local.md) · [部署方案与费用评估](docs/d2-deployment.zh-CN.md) · [官方 SDK 兼容性](docs/v8-sdk.md) · [独立服务与跨进程验证](docs/v8-local.md) · [OAuth 合成授权示例](docs/v8-oauth.md) · 运行 `node examples/v8-oauth.mjs` 验证 PKCE、令牌轮换和撤销。

## 快速入门

在项目根目录运行，无需安装依赖。

```sh
node demo.mjs
```

```text
模拟来信 · 今天有三颗星星
模拟来信 · 再加两颗，一共有几颗？
模拟回信 · 一共有五颗星星。
通过 · 2 条来信合并为 1 次提交，1 次重复被拦截，1 条回复送达指定模拟联系人。
```

[演示程序](demo.mjs) 还会重复投递第一条消息，并检查回复数量、目标联系人与清理请求。

### 亲手模拟一次回执丢失

```sh
node simulate.mjs examples/recovery.json
```

输入两行虚构文本，再按一次回车提交空行。首次提交已成功，但模拟服务丢失了响应。观察终端里的累计计数。

| submits | queries | deliveries | confirmed |
|---:|---:|---:|---:|
| 1 次提交 | 1 次查询 | 1 次写入收件箱 | 1 次确认 |

输入 `/exit` 处理剩余消息并退出。用 `node simulate.mjs` 体验无故障模式。运行 `node --test` 执行离线测试。

## 自定义平台

运行 `node examples/custom-adapter.mjs`。同一个核心可以接收不同平台的私聊事件。这个[示例](examples/custom-adapter.mjs)使用 Slack 风格的虚构输入，合并两条消息，再通过离线连接器读信、回写和确认。

参阅[适配器开发与 V8 接口设计](docs/adapters.md)。真实平台传输由使用者提供。

可选的 [Windows 私有 Sites 指南](sites/README.md) 使用 C14 通信协议。C16 在 Codex 协助下使用 C15-r3 和全新私有站点，完成原有 Dot 与模拟平台的一次文字往返。C17 仅做离线验收，未测试真实 QQ。

## 消息如何通过桥接核心

![从输入、过滤、内存队列到模拟回复、收件箱和回执确认的六步路径](docs/assets/flow.svg)

[输入过滤](src/text-policy.mjs) 和 [引擎](src/core.mjs) 检查文本、来源及重复编号。[队列](src/queued-bridge.mjs) 按顺序合并消息。[模拟服务](src/simulation.mjs) 生成回复，写入指定联系人的模拟收件箱，再核对回执。

| 故障发生在哪一步 | 处理方式 |
|---|---|
| 服务已处理请求，提交响应丢失 | 用原编号查询结果，避免重复提交 |
| 回复已写入收件箱，投递回执丢失 | 停止会话，留待核对，避免重复发送 |

这两种故障都能通过 [JSON 配置](docs/guide.zh-CN.md) 复现。队列、确认状态及去重窗口只在当前模拟会话中有效。

## 在自己的代码中使用

把下面的示例保存为项目根目录下的 `example.local.mjs`，运行 `node example.local.mjs`。

```js
import { createSimulation } from './index.mjs'

const sim = createSimulation({ maxWaitMs: 0 }, text => text.replaceAll('\n', ' / '))
try {
  sim.receive(1, '早上好')
  sim.receive(2, '今天晴天')
  console.log(await sim.drain()) // ['早上好 / 今天晴天']
} finally {
  await sim.close()
}
```

[完整接口与限制](docs/guide.zh-CN.md) · [模块入口](index.mjs) · [故障测试用例](test/simulation.test.mjs)

## 数据与许可

请只输入虚构消息。终端可能保留显示内容，部分重启测试使用临时 SQLite 文件。使用底层持久化队列时，消息正文和标识符可能写入磁盘。

本项目采用 [MITNC-1.0](LICENSE)。分发副本时请保留许可要求的声明及限制。
