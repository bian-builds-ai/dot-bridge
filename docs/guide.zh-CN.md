# 配置与接口

[返回首页](../README.md) · [English](guide.en.md)

## 自由输入与故障模拟

运行 `node simulate.mjs`，每行输入一条虚构消息。空行提交当前轮，输入 `/exit` 或结束输入会处理剩余消息并退出。默认返回一条固定回复。程序不保存聊天日志，终端可能保留显示内容。

运行 `node simulate.mjs examples/recovery.json`，连续输入两条短消息再按空行。示例模拟服务已接收请求，但首次提交的响应丢失。预期看到一条回信，统计中 submits、queries、deliveries 和 confirmed 均为 1。所有统计按当前进程累计。deliveries 统计模拟收件箱写入，confirmed 统计已获回执的次数。

可将 [示例配置](../examples/recovery.json) 另存为 demo.local.json 并运行 `node simulate.mjs demo.local.json`。仅支持 UTF-8 JSON 对象，所有字段均可省略。未知字段、越界值和敏感回复会被拒绝。配置没有地址、账号或凭据字段。

| 字段 | 默认值 | 说明 |
|---|---|---|
| maxBatch | 5 | 每批 1 至 5 条，合并文本含换行最多 500 个 UTF-16 码元 |
| maxWaitMs | 2600 | 0 至 2600 毫秒，从首条入队起算，0 表示处理时无需额外等待 |
| capacity | 16 | 待处理上限 1 至 16 条，满时拒绝新消息 |
| latencyMs | 0 | 每次模拟提交额外等待 0 至 2000 毫秒 |
| reply | 已收到模拟消息。 | 固定回复，最多 300 个 UTF-16 码元 |
| fault | none | lost-submit 模拟首次提交响应丢失，lost-receipt 模拟首次写入收件箱后回执丢失 |

lost-receipt 会中止会话并以非零状态退出，避免重复投递。处理由空行或程序调用驱动，等待上限不会让控制台在用户输入过程中自行发送。

## 作为模块调用

在仓库根目录的 .mjs 文件中使用下列代码。回复函数只接收合并后的文本，必须同步返回合规字符串。示例只执行本地代码，请勿将不可信函数传入。

```js
import {createSimulation} from './index.mjs'

const sim = createSimulation({maxWaitMs: 0}, text => text.replaceAll('\n', ' / '))
try {
  sim.receive(1, '早上好')
  sim.receive(2, '今天晴天')
  console.log(await sim.drain()) // ['早上好 / 今天晴天']
  console.log(sim.stats())
} finally {
  await sim.close()
}
```

receive 使用 1 至 2147483647 的整数消息编号，返回是否入队。请勿复用编号，内存去重窗口为最近 2048 条。drain 返回本轮回复数组，处理中并发调用 receive 或 drain 会报 busy。失败后应关闭实例，不能自动重放。close 可重复调用，释放内存资源并放弃未处理的队列，先调用 drain 可处理剩余消息。

[公共入口](../index.mjs) 还导出 createEngine、createLocalConnector、onebotProtocol、defaults、parseConfig、Engine、Bridge、QueuedBridge、onebot11 和 official。Engine 的第五个参数仅接受 maxBatch、maxWaitMs 和 capacity。低层接口要求调用方提供可信的传输与服务实现，不自动提供认证。请阅读[连接器契约](contract.md)。

## 代码导览

| 目录 | 用途 |
|---|---|
| src/ | 队列、合并策略、协议适配器、文本过滤、回执及异常恢复 |
| fixtures/ | 虚构私聊事件和本地模拟收件箱 |
| test/ | 重启、去重、回写、协议边界及保护机制的回归测试 |

从 [demo.mjs](../demo.mjs) 开始，查看 [Engine](../src/engine.mjs) 如何通过注入的函数调用服务和发送回复。协议示例只描述数据格式与接口，不含平台客户端、私有服务或真实登录流程。当前版本没有连接真实 QQ 或 AI 助手的能力。



## 如何判断故障演练是否正确

将配置副本的 fault 改成 `lost-receipt`，运行 `node simulate.mjs demo.local.json`，输入一条消息和空行。程序会提示回执丢失，退出码为 1。模块调用会收到 `review_required`，此时 deliveries 为 1，confirmed 为 0。不要自动重放。

每批收到的回复来自同步函数或固定文本。文本过滤仅拦截部分明显的敏感内容。请使用虚构数据。队列已满、编号重复或文本不合规时，receive 返回 false。stats 的 filtered 只统计文本过滤，不能代表所有拒绝情况。

运行 `node --test` 验证。Node 的可选权限模式可能禁用 fsync，影响租约和恢复测试。请在普通 Node 24 环境中运行完整测试。
