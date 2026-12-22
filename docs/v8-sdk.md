# 官方 SDK 互操作与部署准备 · SDK interoperability

[本机服务](v8-local.md) · [OAuth](v8-oauth.md) · [客户端](../interop/check.mjs) · [合成宿主](../interop/host.mjs)

## 复现 / Reproduce

在源代码根目录使用 Node 24、pnpm 11 和 PowerShell。根项目不安装 SDK。只在新建的外部目录中安装锁定的测试依赖。安装阶段需访问 npm 注册表，后续测试只用本机回环及临时文件。

```powershell
$lab = Join-Path $env:LOCALAPPDATA ("v8-sdk-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $lab | Out-Null
Copy-Item interop/package.json,interop/pnpm-lock.yaml $lab
pnpm --dir $lab install --frozen-lockfile --ignore-scripts --store-dir=./store --registry=https://registry.npmjs.org
node interop/check.mjs $lab v1
node interop/check.mjs $lab v2
node --test
```

逐条确认退出码为 0。前两条 node 命令是可选互操作套件，独立于最后一条零依赖回归。只使用自己创建的可信安装目录，测试会执行该目录的依赖代码。复跑可直接使用已安装的目录。

Run from the repository root with Node 24 and pnpm 11. Only install inside a fresh private lab outside the checkout. Both SDK commands must exit zero, separately from the dependency-free Node suite. Reuse the lab for offline checks. The HTTP client and the synthetic host run in separate processes. Never use production credentials or real message data.

## 验证边界

| 客户端 | 实测版本 | 协议 |
| --- | --- | --- |
| @modelcontextprotocol/sdk | 1.32.3 | 2025-11-25 |
| @modelcontextprotocol/client | 2.6.0 | 2025-11-25 |

采用 [TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) 的 Client、StreamableHTTPClientTransport 和 auth。两次均检查 initialize 响应版本。v2 使用兼容协议，D2 另测了自动回退和原生版本固定模式，见[部署研究](d2-deployment.zh-CN.md)。测试按锁文件安装 Zod 4.6.7。服务端仍由本项目实现。

1. 首次连接触发 401。SDK 自动发现受保护资源与授权服务器，按 discover 权限发起 S256。合成宿主批准一次，客户端检查回跳地址、state 和 iss。验证工具列表及 DELETE。
2. 显式申请 discover subscribe read reply。v2 在内存保留发现状态，回调传递 iss，另验证错误 issuer 在兑换前被拒绝。v1 的回跳校验由测试客户端补足。
3. events/list 和 events/subscribe 通过 SDK 通用 request 与自定义响应 schema 调用。事件扩展没有专用 SDK 接口保证。宿主用 IPC 注入一条合成消息，通过内存模拟 webhook 挑战和通知，向客户端提供事件编号。read_event 与 reply_event 走 SDK callTool。
4. 读后强制结束宿主，使用同一 SQLite、配置、随机测试密钥重启。客户端确认宿主异常退出，使用仍有效的原令牌检查旧会话返回 404，保留事件编号，显式调用 SDK 刷新并新建会话，回写后由宿主核对答案。这里不覆盖客户端同时崩溃、真实消息发送、平台回执或公网 webhook。
5. 模拟时钟推进到访问令牌过期，验证 401、刷新和 ping。撤销与旧刷新令牌重放用原始表单 HTTP 注入，检查失效和订阅撤销。没有更改系统时钟。

Both SDKs exercised protocol 2025-11-25. The event methods are custom requests. Consent, event injection and webhook delivery are synthetic. The client survives a forced host restart. Refresh is explicitly initiated. These tests do not certify a real Dot, provider, platform, public webhook, or native 2026 protocol support.

## 部署前置条件 / Deployment gates

- 保持现有 CLI 只监听回环。生产方案需独立 HTTPS 入口与预配置的规范 issuer、resource、回跳白名单，禁止从任意 Host 或转发头推断。反向代理覆盖不可信转发头，保护代理到后端的连接，关闭敏感 URL、请求头和正文日志。参见 [MCP 授权规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization) 和 [RFC 9700 §4.13](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.13)。
- 接入真实身份服务前先使用隔离测试租户，核对授权服务器元数据、受众、客户端、作用域、所有者与路由绑定。签名令牌验证或内省失败时拒绝访问。固定回跳与 PKCE，校验 state、iss，验证撤销和密钥轮换。参见 [RFC 9207](https://www.rfc-editor.org/rfc/rfc9207.html) 与 [OAuth 2.1 草案](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-v2-1)。当前回环 HTTP issuer 仅用于合成实验。
- 正式密钥与数据库分开托管，使用单独服务身份、受限 ACL、系统密钥库或 KMS。先测试丢钥拒绝启动、加密备份恢复和轮换中断，再评估真实数据。不要复用本地 synthetic.key 或将自测 stdin 批准通道接入生产。
- 启用外部事件前单独验收回调目标限制、签名、重复事件、过期、限流、撤权与真实平台回执。当前尚未部署或连接这些服务。
