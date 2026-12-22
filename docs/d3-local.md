# D3 · 私有代理与隧道前置验证

[部署选择](d2-deployment.zh-CN.md) · [SDK 测试](v8-sdk.md) · [授权](v8-oauth.md)

## 运行范围

主路线是 [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels)。D3 只验证隧道内侧的回环端点和进程间接口，未创建隧道或云端服务。不要把当前合成 issuer 发布到公网。Sites 仍是托管移植候选，VPS 仍是独立部署候选。两者都没有在本阶段部署。

### Windows 本地复现

在可信用户目录创建新实例，Node 24+，需有系统自带 Windows PowerShell。停止同一实例的其他进程。命令仅使用合成身份。

```powershell
$dir = Join-Path $env:LOCALAPPDATA ("v8-d3-" + [guid]::NewGuid())
node v8-local.mjs init-protected $dir
node examples/d3-preflight.mjs $dir
node --test test/d3-agent.test.mjs test/d3-webhook.test.mjs
node --test
```

预检自行启动并关闭子进程，检查 /mcp 的 401、发现元数据、IPC 状态及私有路径不经 HTTP 暴露。只能对新建、无活动订阅的合成实例运行。它没有验证隧道端的 Host、身份转发、外部授权或云端出站能力。

init-protected 通过 Windows [DPAPI CurrentUser](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.protecteddata) 封装新生成的合成数据库密钥，密钥走匿名管道，磁盘保存 synthetic.dpapi。普通 init 为兼容旧实验仍创建明文 synthetic.key。不能混用。仅使用新实例，不会迁移、触碰任何旧凭据。损坏或无法解密即退出。DPAPI 不能防止同一用户下的恶意程序，也不能替代目录权限、恢复密钥与受保护备份。密钥丢失无法恢复内容。

## 代理契约

[代理 API](../src/v8/agent.mjs) 的 startLocalAgent(绝对目录) 创建一个专用服务子进程。使用返回对象的 call、events 和 close。控制面只信任拥有子进程管道的宿主。一个实例只运行一个代理，适配器须自行验证来源和固定联系人，不允许向外部暴露任意 IPC 命令。只有被信任的本机测试程序才能使用 approve 一次性批准摘要。MCP 令牌无 agent、bridge 或 dispatch 权限。

| call 请求 | 处理 |
| --- | --- |
| {op:'status'} | 启动时查询一次，检查 inactive、ready、review 和 available |
| {op:'submit',id,source,text} | id 是稳定的请求 UUID，source 是平台原消息编号，文本最多 500 字符。仅将持久化成功视为接收。重连复用相同编号 |
| {op:'take'} | 原子写入 handoffs 后才返回一条可发送回复及 expiresAt。仅按固定联系人发送，发送前重查时限。未完成时返回 empty、inactive 或 review |
| {op:'outcome',id} | 按原 UUID 查询已有交接记录，只返回 id 和 state，不返回回复、收件人或回执 |
| {op:'confirm',id,receipt} | 仅在平台确认后提交真实稳定回执。同一回执幂等，冲突回执拒绝。确认及清理同一事务完成 |

监听 events 的 changed、fault。changed 只是提示，注册后应先查一次状态。处理完一条后再查下一条。synthetic-event 仅传递模拟回调编号给本机接收夹具，不代表真实 Dot。代理按启动、提交、MCP 读写及订阅变更唤起。订阅、OAuth 授权族、核对期与任务期限取最近的一次性定时器，空队列不做周期查询。撤销关联订阅后在事务提交后通知，持久状态以数据库为准。出现 fault 或通信中断应停止处理并重新启动，不能将超时当作未发送。结束时 await agent.close()。

take 后崩溃会进入 review，阻止再次领取和新提交。核对原平台记录后仅在确认收到时补交原回执。没有可靠回执时保留现场，不得切换旧版、操作数据库或换编号重发。撤权或核对期结束时按下表处理。保留期并非永久去重，清理后不得重放历史输入。交接记录与来源防重共用原保留期。切勿将旧版程序用于升级后的数据库。此 API 为单条入口，未实现平台收件箱本地持久化；平台在 submit 确认前仍需保留输入。

## D3.1 故障恢复

| outcome 状态 | 操作 |
| --- | --- |
| review | 当前仍可核对。仅取得确切回执后使用 confirm。status 返回 reviewEnd 供显示，实际窗口还受订阅和授权有效期限制。 |
| confirmed | 成功回执已记录，禁止再次发送。 |
| unconfirmed_closed | 已过核对期、撤权或订阅到期。内容已清除，结果仍未知。拒绝补交回执与重新领取。新请求可继续，撤权后须先重新授权并订阅。 |
| absent | 没有交接记录或记录已清理，不能推断是否送达。 |

核对期自事件过期起算，默认再保留 15 分钟。旧版已经失败且无回执的交接记录无需修改数据库，按新规则自动停止阻塞。解除阻塞不恢复过期的后续消息，不延长去重期限。服务停机时在下一次访问执行到期检查。限同一实例单写入宿主，跨进程通知不由 SQLite 广播。

首次启动会避开低端口和 10080。已绑定受限端口时返回 invalid_port，不擅自更换 issuer。保留旧目录，在新路径初始化并重新授权。DPAPI 子进程错误仅公开白名单分类，命令行入口写入标准错误，代理启动失败从 error.code 获取。key_spawn_EPERM 等表示启动或执行受限，key_unavailable 表示助手返回失败，先核查原 Windows 身份及存储，勿覆盖密钥。

## 回调和订阅

- 示例进程固定使用模拟回调。只有可信宿主显式构造 createWebhook('https://receiver.example.invalid/hooks/') 并将 webhook 传给 openV8，才选择 HTTPS 发送器；不能同时传入 deliver。示例地址仅占位。前缀绑定数据库身份，选定后实例不可改用其他前缀。禁止从订阅请求自选白名单。实际接入前须核准服务域名、路径与出站策略。
- HTTPS 模块仅接受固定域名、443、限定路径字符、无查询串的回调。逐次解析 IPv4 A 记录，拒绝混合或特殊地址，连接选定 IP，保留原 Host、SNI 与 TLS 证书校验。无重定向、无连接复用，响应体限制 8 KiB。拒绝 IPv6 和复杂路径是当前保守边界。自动化测试替换 DNS 和底层发送，不代表真实 TLS、公共 DNS 或平台已验收。签名只覆盖序列化一次的字节，握手后才存储加密 URL 与密钥。有效订阅不允许改换 URL。
- 根据 [OpenAI MCP Events](https://developers.openai.com/plugins/build/mcp-events)，接收方负责续订。服务收到 ttlMs 为 null 或缺省时授予一小时，合法正整数上限截至一天。不会自行延长授权。续订重复验证挑战，订阅 ID 稳定，轮换时最多 30 秒新旧密钥双签。到期即停止，禁止靠续订复活已撤权事件。
- [scheduleRenewal](../src/v8/renewal.mjs) 是本机模拟接收方工具，传入初始订阅结果和支持 AbortSignal 的续订函数。剩余时间至少一秒，按 75% 调度，只有显式 transient 错误才有限重试，取消或过期后不再续排。回调负责持有同一主体、地址和合法授权，并复用未决轮换请求。真实 ChatGPT 负责自己的续订，不能通过这个工具替它续权。

## 证据与限制

[双进程测试](../test/d3-agent.test.mjs) 在读取后和领取回复后分别终止平台代理与 V8 服务，模拟接收方在第三个进程保留授权与事件编号。恢复后测试同一事件回写和投递待核对。未覆盖三方同时崩溃、真实平台回执、真实 OAuth 客户端注册或隧道兼容性。[回调测试](../test/d3-webhook.test.mjs) 验证地址、签名、续订和异常注入。SDK 兼容性仍按 D2 边界执行。

D4 前应确认目标工作区权限、隧道与授权服务器的身份映射、公开 issuer 与回跳地址、可信出站回调范围，以及平台使用条款。不得直接转发本地示例端点或给隧道附带长期测试凭据。

## English summary

Run the PowerShell block with a fresh private Windows profile. The preflight validates only the local MCP and IPC boundary. No real tunnel, external receiver, account or cloud service is used. The HTTPS driver is opt-in and tested with stubbed DNS and transport. The CLI always echoes synthetic challenges. A durable handoff requires a verified platform receipt. An uncertain send must be reviewed and never retried blindly. Use outcome with the original request UUID. After review expiry or revocation, unconfirmed_closed releases the queue without recording success. An absent record never proves non-delivery. Legacy init still uses a plaintext test key. Never use production credentials.
