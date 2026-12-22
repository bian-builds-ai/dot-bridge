# V8 · 合成本机授权 / Synthetic loopback authorization

[独立启动与复现](v8-local.md) · [示例](../examples/v8-oauth.mjs) · [测试客户端](../fixtures/oauth-demo.mjs) · [测试](../test/oauth.test.mjs) · [HTTP](v8-http.md) · [事件与恢复](v8.md)

Node.js 24+。只用合成身份。示例在内存中执行，测试还会建立临时 SQLite 文件。需要本机回环与子进程权限。

```sh
node examples/v8-oauth.mjs
node --test test/oauth.test.mjs
node --test
```

## 接线

在 openV8 参数中增加 `oauth:{redirectUri,consent}`，保留 config、key、path、verify、deliver。将实例传给 `await listenV8({server})`。启用 OAuth 时禁止同时注入 C1 authenticate。不要把 server 对象交给不可信代码。结束先关闭监听，再关闭数据库。

- 每个数据库预登记一个公共客户端，使用 config.client 和一个精确的 IPv4 回环 redirectUri。只接受合成单用户。consent 是可信宿主的同步判断，只有明确返回 true 才同意。示例预登记一次性的完整测试参数并对照检查，直接检查 302 Location、state 及 iss 后兑换，不跟随重定向。无真实浏览器登录、账号选择或同意页面。切勿改为无条件批准。
- MCP 使用实际本机 origin 作为外部 issuer，资源为该 origin 下的 /mcp。config.issuer 和 config.audience 是固定的 V8 内部路由别名。外部参数不能指定所有者或目标。OAuth authority 验证外部资源和客户端后，按配置映射到内部声明。原 verify 仍用于可信宿主提供的非字符串句柄。
- 仅支持 discover、subscribe、read、reply。必须请求 discover，按需追加其他权限。bridge、dispatch、resume、review、delivery 只能由可信宿主独立授予。订阅与授权族绑定，即使属于同一路由，另一笔授权也无法替换或读取该订阅。切换授权族前先撤销旧授权或取消订阅。

## 端点与约定

| 端点 | 行为 |
| --- | --- |
| GET /.well-known/oauth-protected-resource/mcp | 返回 resource、authorization_servers 及支持的 scope，另支持根路径发现 |
| GET /.well-known/oauth-authorization-server | 返回签发者与授权、令牌、撤销端点。公共客户端，无客户端密钥 |
| GET /authorize | response_type=code，client_id、redirect_uri、resource、scope、state 和 S256 code_challenge 必填。state 为 16–256 个 URI 非保留字符。仅回跳登记地址 |
| POST /token | 表单必须包含 grant_type，缺失时返回 invalid_request，未知类型返回 unsupported_grant_type。授权码模式携带 client_id、resource、code 和 code_verifier。若提交 redirect_uri 须完全一致。刷新模式携带 client_id、resource、refresh_token，scope 省略或不变 |
| POST /revoke | 表单提交 client_id、token，可附 token_type_hint。重复撤销或未知令牌统一返回 200 |
| /mcp | Authorization Bearer，401 提供 resource_metadata，权限不足时 403。每次换令牌后重新 initialize，禁止沿用旧会话编号 |

授权码 60 秒内一次使用。验证器为 43–128 个非保留字符。访问令牌最长 300 秒。刷新令牌每次更换，旧访问令牌立即失效。同一笔授权的总有效期为 24 小时，最多轮换 512 次。每库最多 256 条未兑换授权码记录和 128 个有效授权族。HTTP 会话上限仍为 32。授权表单上限 8192 字节。

客户端、回跳地址、state 或表单解析不可信时直接拒绝。可信回跳上的授权参数错误通过 302 返回 error、state 和 iss，不签发授权码。

只允许单个刷新请求在途。并发刷新会触发重放检测。已用刷新令牌重放，或已兑换的授权码在关联授权族存活期间通过正确的 PKCE 再次兑换，都会撤销整笔授权。刷新结果丢失时重新授权，禁止盲重试。撤销访问或刷新令牌会撤销整个授权族，并在同一事务中撤销相关订阅、清除待处理正文与回复。授权族过期在下次访问数据库时生效。HTTP DELETE 只终止会话。

## 存储与限制

- 通过 V8 的 SQLite 事务保存授权记录、轮换代次和回环端口。凭据只存 HMAC 摘要。PKCE 挑战值、权限、时间及随机授权族编号可见。不要记录请求头、授权 URL、Location、表单、响应正文、令牌及验证器。测试密钥不要用于真实服务。
- 持久化启动需原数据库、主密钥、路由配置及回跳地址。首次监听选择本机端口，重启必须成功重新绑定同一端口，端口冲突则停止。HTTP 会话不跨进程。不要在不可信的多用户机器上使用该 HTTP 方案。
- 首次启用时用新库或已备份的库副本，先取消 C1 活跃订阅。已启用的库拒绝本版无 OAuth 模式打开。旧程序不识别此限制，不得交替打开数据库。
- 本机 HTTP 为开发例外。此版未实现公开 HTTPS、真实身份提供方、用户同意页面、动态注册、官方客户端互操作或真实 Dot 回调。不能作为公网授权服务器使用。

## English

Use Node 24+ with loopback access. Run the commands above. Supply openV8 with oauth containing an exact pre-registered loopback redirectUri and a trusted synchronous consent decision. Pass only server to listenV8. The fixture checks a single pre-approved synthetic request and inspects the redirect without following it. Do not use real identities, secrets or an unconditional approval function.

Discover metadata from the MCP 401 challenge. Use authorization code with S256 PKCE, a fresh state, the registered client and exact /mcp resource. Verify the redirect, issuer and state. Use form-encoded token and revocation requests. Request discover and only needed subscribe, read or reply scopes. Host operations stay separate. Session IDs do not authorize access.

Codes last 60 seconds, access tokens up to five minutes and families up to 24 hours. Serialize refreshes and initialize a new MCP session after rotation. Spent code digests persist until family removal. Replay with valid PKCE, even after the code expires, or reuse of a spent refresh token revokes the family and its subscription. Reauthorise after a lost refresh response. Store only keyed credential digests. Restore the original database, key, configuration, redirect and loopback port after restart. HTTP sessions are ephemeral. Local HTTP and injected consent are test-only. No real OAuth provider or Dot has been connected.

参考 / References · [MCP Authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization) · [RFC 7636](https://www.rfc-editor.org/rfc/rfc7636.html) · [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html)
