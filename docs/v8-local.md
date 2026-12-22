# 本机独立运行 · Standalone loopback service

[D3 Windows 加密实例与代理](d3-local.md) · Node.js 24+ · 无需安装依赖 · 合成身份专用

从源码根目录打开 PowerShell。请选择受当前用户保护、未同步到云盘的本机目录。下面生成全新的目录名，保留变量即可复跑。无需 Git、原私有项目、QQ 客户端或任何已有凭据。

```powershell
$instance = Join-Path $env:LOCALAPPDATA ("V8-demo-" + [guid]::NewGuid())
node v8-local.mjs init $instance
node examples/v8-probe.mjs $instance
```

看到 `initialized` 和 `PASS discovery PKCE MCP scopes restart refresh revocation` 表示探针通过。再次测试只运行第三行。探针自行启动、停止和重启服务，运行前应先退出同一实例的独立服务。

## 手动运行

```powershell
node v8-local.mjs serve $instance
```

启动行只列出回环 MCP 地址、合成 client 和预登记 redirectUri。输入 `stop` 并回车退出，关闭标准输入也会停止。仅绑定 127.0.0.1。首次服务启动时分配端口，此后固定。占用时拒绝启动，请先确认原进程状态，不得修改数据库绕过端口绑定。异常退出后使用同一目录重启。HTTP 会话、尚未使用的同意决定不跨进程。SQLite 保留授权和轮换状态。

服务默认拒绝授权。探针通过专用子进程标准输入传入 `approve <sha256>`，只同意一笔匹配请求，30 秒后失效，后一笔批准取代前一笔。摘要是以下字段值按顺序形成数组后 JSON.stringify 的 UTF-8 SHA-256 小写十六进制。

```text
client_id redirect_uri resource response_type code_challenge_method code_challenge scope state
```

标准输入属于可信控制面。不要复制他人提供的批准命令。手动模式不提供交互式身份登录或浏览器批准页面。其他输入会使服务停止。

## 数据与边界

- init 只创建新目录。父目录须已存在，实例放在仓库外。初始化异常会按文件身份回滚；发现额外文件时保留 .initializing 阻止启动。强制退出、文件系统异常或并发改动时标记不保证存在，不能凭标记缺失认定初始化成功。遇到 partial_instance 请保留现场另选新路径，勿自行删除标记。不要用现有项目数据库。
- settings.json 使用 [固定合成身份](../examples/v8-offline.json)。仅在停机时调整 eventTtlMs（1000–240000）、reviewTtlMs（1000–86400000）、retentionMs（86400000–2592000000）和 capacity（1–100000），时间均为整数毫秒。重新启动时校验。变更不会重写已有记录的绝对期限。
- synthetic.key 为随机 32 字节本机测试密钥，明文存放在 queue.sqlite 旁。操作系统目录权限是保护边界，程序不配置 Windows ACL。不要共享、上传、备份到公共目录或填入真实密钥。密钥错误、配置无效、数据库丢失会中止启动，不能靠重新初始化原目录进行恢复。仅在可信个人机器使用。
- [独立客户端](../examples/v8-client.mjs) 不导入项目服务端、fixture 或数据库。通过 HTTP 401 发现资源与授权服务器，检查同源端点，使用 S256 和 discover 权限，校验 302 回跳但不访问该地址。验证 MCP 初始化、工具和事件发现、越权读取 403、重启后旧会话 404、刷新及撤销后旧令牌 401。探针不打印授权材料。
- 服务仅模拟 webhook 挑战应答，无对外连接、消息入口、投递 worker 或平台权限。验证范围限于自编客户端与本项目的 HTTP 子集。另有[官方 SDK 隔离验证](v8-sdk.md)。TLS、真实 OAuth 提供商、Dot 和实际平台联调仍待验证。参见 [授权约定](v8-oauth.md) 和 [HTTP 限制](v8-http.md)。

## English quick start

Run the PowerShell block above from a clean source tree with Node 24+. Use a fresh absolute directory outside the checkout under your private local profile. Repeat the probe without repeating init. For manual use run serve and type `stop` to exit. Stop the manual service before running the probe. Keep the original directory and port across restarts.

Synthetic data only. The raw random test key lives next to SQLite. Protect the whole directory and never distribute it. Only the timeout and capacity fields are configurable. The child process accepts a single matching consent digest over trusted stdin for 30 seconds. The separate HTTP client exercises discovery, PKCE, MCP permissions, restart, rotation and revocation without following redirects. There is no external delivery, real identity provider, browser login or third-party SDK certification.
