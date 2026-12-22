# D4-B · Windows 官方客户端本地验证

本阶段只使用 [OpenAI 发布包](https://github.com/openai/tunnel-client/releases/tag/v0.0.23) 的 dev proxy。它在本机内存中模拟控制面，无需 Platform 账户或隧道。此验证不属于默认 Node 测试套件。根项目保持零第三方运行依赖。

## 复现

使用 Windows x64、Node 24 和本人控制的独立空目录。只从官方发布页获取下表指定版本，用 Get-FileHash 对照 [发布摘要](https://github.com/openai/tunnel-client/releases/expanded_assets/v0.0.23) 后仅解出 tunnel-client.exe。不要将程序、配置或密钥放进源码库。此版本在测试机上显示 Authenticode NotSigned，哈希只能确认与发布文件一致。若组织要求签名，请停止。升级时重新审核版本与摘要。

| 文件 | SHA-256 |
|---|---|
| tunnel-client-v0.0.23-windows-amd64.zip | `9a6916c05318ec1eca4caeb2b1706e6f888560476633784aa93b887519bc5e36` |
| tunnel-client.exe | `c1a06b0ee0f6f5c50eef66069d97a1936188420717f20f9461e39d5f127932a4` |

在仓库根目录执行，示例假设实验目录与仓库同级。

```powershell
node interop/d4-check.mjs ../d4b-client-lab/tunnel-client.exe
node interop/d4-check.mjs ../d4b-client-lab/tunnel-client.exe --loopback
node --test
```

第一条校验平台、可执行文件摘要、版本和参数。第二条额外启动临时 V8 和官方 dev proxy。子进程使用环境变量白名单，工作目录与用户目录都指向实验目录。仅使用动态 127.0.0.1 地址，不传个人凭据，不启用跟踪，不执行 init、run 或在线 doctor。客户端运行期限 20 秒，测试结束主动关闭。若报 loopback_denied，检查执行环境是否允许子进程与本机 TCP。不要更改防火墙或降低认证要求。

## 结果与边界

- 合成客户端通过本机 V8 直接完成 PKCE，取得临时令牌。经 dev proxy 转发的 MCP 请求验证 401 challenge、Bearer、initialize、202 通知、会话、工具发现，错误 Origin 得到 403，错误会话 404，错误协议版本 400。V8 仍严格校验本机 Host。未修改 HTTP 策略。
- events/list、events/subscribe、read_event、reply_event 经代理。事件输入、本机模拟 Webhook、存储结果核对及撤销使用夹具直连。撤销后经代理请求返回 401，订阅变为 inactive。无真实平台投递。
- 本机客户端日志提示 HTTP OAuth 目标不符合 HTTPS 要求。检查脚本仅输出分类提示，未放宽明文限制。401 challenge 存在不能证明托管端可发现、兑换或刷新令牌。下一阶段先核实真实授权服务器和资源标识、浏览器回跳、撤销及密钥管理，再决定是否创建隧道。参见 [官方隧道指南](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels)。
- [两代 SDK](v8-sdk.md) 单独直连 V8，支持 2025-11-25。自动协商可回退，强制 2026-07-28 仍失败。未实测官方托管控制面、真实 Dot 唤醒或 QQ。
- [本机代理](d3-local.md) 的 agentHost 负责调度核对截止。自行嵌入时不能仅依赖 onChange，单纯时间流逝不改变 rev。按状态中的 now 和 reviewEnd、refreshBefore、队首期限与重试时间设置最近一次定时器，到时重新查询状态。未确认关闭不得重发。
