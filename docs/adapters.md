# 自定义平台与 V8 连接器 · Adapter and connector contracts

[首页](../README.md) · [English home](../README.en.md) · [Runnable example](../examples/custom-adapter.mjs)

[必读 · 长度、状态、超时与恢复 / Limits, responses, timeouts and recovery](contract.md) · [独立连接器 / Mock connector](../examples/mock-connector.mjs)

## 接入自己的平台格式

从项目根目录运行 `node examples/custom-adapter.mjs`。先阅读 [Slack 风格示例](../fixtures/slack-dm.mjs)，再按 [跨平台测试](../test/platforms.test.mjs) 验证自己的适配器。示例只识别人工构造的私聊子集，不能直接接收平台推送。

1. 为每个账号与联系人组合创建独立实例。调用 `createEngine({binding,protocol,call,notify,options})`。binding 只填固定的 adapter、account、peer 字符串。options 和 notify 可选。观测回调 notify 可同步返回或返回 Promise，停机不等待它完成。核对时请查看[停机快照](contract.md)。
2. protocol.name 必须等于 binding.adapter。同步 decode(raw, binding) 应先校验平台事件，拒绝群聊、自发消息、附件和未知类型。拒收返回 null。正常返回包含 adapter、account、peer、source、text、kind 和 direction 的对象。source 是稳定的原消息编号字符串。kind 固定为 friend，direction 固定为 inbound。可指定毫秒时间戳 expiresAt，核心将有效期限制在入队后四分钟内。
3. send(row, binding) 只向绑定目标发送。row 包含 id、peer、source 和 answer，合并时 source 取首条。成功返回非空远端回执字符串，最长 256 个字符。超时、异常或无效回执将暂停后续投递并要求核对。可选 connected 布尔属性、同步 validateReply(text) 和 confirmed(id) 分别用于连接状态、协议限制及本地确认。validateReply 在失败时抛错。
4. 调用 engine.receive(raw) 入队，返回布尔值。宿主负责定期 await engine.tick()，需要时调用 engine.maintain() 重试清理。错误应停止调度。退出时 await engine.stop()，返回 false 表示仍有待核对请求。队列、去重及回执状态均在内存中，重启后不能依赖它们防重。
5. 旧版 Engine 构造函数继续支持 OneBot 链接。新接口可使用 onebotProtocol(link,binding) 或 official(bot,appId)。适配器代码运行在同一进程，必须可信。来源验证、授权和回执真实性由传输方负责。

## V8 离线原型

`createLocalConnector()` 为一条固定路由返回独立的 call、responder 和 close。宿主分别传递能力。不要将整个对象传给平台适配器。

| 角色 | 可用操作 | 约束 |
|---|---|---|
| 桥接侧 call | status、submit、query、forget | 同一编号与正文幂等，不同正文拒绝。每实例同时保留一个活动项，完成后按编号清理 |
| 模拟回复侧 responder | event、read、reply | 通知只有随机事件编号。先读取，再回写一次。不能指定联系人或查询整个队列 |
| 本地宿主 | close | 清空当前实例，旧引用失效 |

事件默认四分钟有效，访问时惰性清理。过期或已清理的请求编号保留到实例关闭，防止重复发送。原型仅供短期测试，未实现定时物理删除、跨进程持久化、身份认证或真实 MCP 回调。收到外部消息时不得将消息当作执行其他工具的授权。

## 未来的私有部署要求（未实现）

- 每人独立部署。将已认证所有者、指定订阅及路由绑定到记录，禁止按数据库中第一位用户推断归属。桥接凭据与回复侧凭据分离，所有操作逐项校验归属。
- 订阅前验证回调目标和签名挑战，拒绝重定向。订阅可幂等刷新、撤销，失效后停止投递。平台拒绝授权、限流时停止请求。通知只携带随机事件编号。
- 消息与回调秘密加密存储，密钥独立管理。默认不记录正文。定期清理已过期、失败和已完成的内容，给防重标记设保留上限。禁止批量清空他人记录。
- 在真实部署前独立核实平台权限、插件适用条款和使用者知情同意。仅凭 HTTP 成功不能认定原有 Dot 已响应，须验证指定 Dot 自动读取、原事件一次回写、指定模拟收件箱收到回复及取消订阅后停止投递。

## English contract

Run `node examples/custom-adapter.mjs`. The [fixture](../fixtures/slack-dm.mjs) models synthetic direct messages only. Create one `createEngine({binding,protocol,call,notify,options})` per trusted account and peer. The protocol name must match binding.adapter. Use trusted code only.

The optional notify observer may return a promise. Shutdown takes a [snapshot](contract.md) without waiting for observers.

- Synchronous decode(raw, binding) returns null or an object with adapter, account, peer, a stable string source, text, kind set to friend and direction set to inbound. Optional expiresAt is in Unix milliseconds. The queue caps lifetime at four minutes from receipt.
- Async send(row, binding) receives id, peer, source and answer. Use the bound destination. Return a verified, nonempty receipt string up to 256 characters. An uncertain delivery requires review. Optional hooks are connected, validateReply(text) which throws on failure, and confirmed(id).
- Enqueue with receive(raw), schedule tick(), call maintain() for cleanup retries and await stop() on shutdown. A false stop result indicates unresolved requests. In-memory deduplication ends at shutdown.
- createLocalConnector() is an offline fixture. Give call to the engine and responder to a simulated reader. The reader obtains an event ID, reads its text and replies once. Retired request IDs remain in memory until close(). Expiration is checked on access.
- A future deployment needs separate authenticated roles, owner and subscription checks, signed callback verification, expiration, revocation, encrypted storage and bounded retention. This package implements no live Dot service or authorization. Test any adapter against [the shared suite](../test/platforms.test.mjs) before use.
