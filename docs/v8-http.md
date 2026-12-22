# V8 · MCP 本机回环 / Loopback HTTP

[示例 / Demo](../examples/v8-http.mjs) · [回环测试 / Tests](../test/v8-http.test.mjs) · [离线核心 / Core](v8.md) · [MCP 2025-11-25 transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) · [Lifecycle](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)

Node.js 24+，无额外依赖。需要允许连接本机回环。示例使用随机合成凭据，结束时自动停止。

本文说明 C1 注入凭据方式。启用 [C2 合成 OAuth](v8-oauth.md) 后由内置授权模块负责令牌验证，并固定重启后的回环端口。

```sh
node examples/v8-http.mjs
node --test test/v8-http.test.mjs
node --test
```

## 如何接线

从 index.mjs 导入 listenV8，调用 `await listenV8({server,authenticate})`。server 是 openV8 实例。authenticate 是宿主提供的同步函数，必须为每次有效 Bearer 请求返回同一个稳定授权句柄，拒绝时返回 null。后续由 server.checkSession 核对 discover 权限，操作另有独立权限。示例只用进程内随机值映射，不接受真实账号凭据。不要记录请求头、请求正文、事件密钥和会话编号。

返回值提供 url 和 close()。仅绑定 127.0.0.1 的系统分配端口，路径为 /mcp。必须先 await listener.close()，再关闭 V8。关闭会断开连接并等待已启动的处理任务，不撤销订阅，不能撤回已经执行的写入。需要停止订阅时先调用 events/unsubscribe。

## HTTP 约定

1. 客户端以 POST 发送一条 UTF-8 JSON-RPC 2.0 消息，Content-Type 为 application/json，Accept 同时列出 application/json 与 text/event-stream。正文最大 65536 字节。禁止批量、压缩正文及带查询参数的路径。Host 必须与监听地址相同。Origin 可以缺省，若存在必须同源。
2. 用带编号的 initialize 请求协商版本。提供 protocolVersion、capabilities 和 clientInfo（name、version）。服务只返回 2025-11-25，客户端不支持时应停止。保存响应头 Mcp-Session-Id。后续请求带该头、MCP-Protocol-Version 和原授权。缺省版本头时依会话协商结果判断。无效版本返回 400。
3. 发送 notifications/initialized 后方可使用工具和事件方法。初始化期间允许 ping。合法通知返回空 202，不执行请求型操作。此版本不发起服务端请求，不实现取消已执行的操作。普通调用返回 JSON。GET 返回 405，不提供 SSE。DELETE 结束会话并返回 204，旧编号返回 404。会话空闲 10 分钟后失效，最多 32 个，超限 429。会话与授权句柄绑定，每次请求仍需验证。
4. 服务仅暴露 V8 的 MCP 侧接口。桥接、派发、人工核对和登记平台回执属于本地宿主能力。events 由离线回调模拟器接收，仍限制为 .invalid 地址。HTTP 成功不代表真实 Dot 已接收或回复。

## English

Run the commands above with Node 24+ and loopback access. The demo opens an ephemeral IPv4 loopback listener and uses synthetic credentials. No external service is required. The event callback stays in process. This is the JSON response profile of Streamable HTTP, with an offline events extension. See [synthetic OAuth](v8-oauth.md) for the optional C2 flow. No SSE, public listener, TLS termination or live Dot integration is provided.

Pass an openV8 server and a synchronous authenticate function to listenV8. Map each accepted bearer token to a stable grant handle, returning null on denial. Never log authorization, session IDs or payloads. Use the returned url. Send one JSON-RPC message per POST with application/json and accept both application/json and text/event-stream. The request limit is 64 KiB. Host must match and any supplied Origin must be same-origin.

Initialize with protocolVersion, capabilities and clientInfo. Check the negotiated 2025-11-25 version. Send Mcp-Session-Id, MCP-Protocol-Version and authorization on subsequent calls. Send notifications/initialized before tools and events. Accepted notifications return an empty 202. GET returns 405. DELETE returns 204 and ends the session only. Sessions expire after ten idle minutes and are capped at 32. Unsubscribe separately. Await listener.close() before closing the database. Test interoperability with an independent MCP client before deployment.
