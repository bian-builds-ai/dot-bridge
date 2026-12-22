# C17 · 私聊适配器 / Private DM integration

协议沿用 C14。首次配置请看 [Windows 指南](../sites/README.md)。遇到异常，先保留本机和站点记录。仅凭 HTTP 状态码无法判断是否需要配对，不能据此自动重发、重新配对、清库或另建站点。

The protocol remains C14. Authenticated event discovery can work before pairing. A 403 may also indicate a missing table. Some storage errors return 503. For HTTP 200, inspect JSON-RPC `error` and tool result `isError` before accepting success. Preserve pending state and reconcile before retrying.

```mermaid
flowchart LR
  A[本人私聊] <--> B[自备适配器]
  B <--> C[通用核心]
  C <--> D[本机设备]
  E[手动测试面板] <--> D
  D <--> F[本人私有 Sites]
  F <-->|事件与工具| G[自己的 Dot]
```

## 新建私有站点时的部署清单

仅供 Codex 在用户批准新建一个站点后使用。先核实账户权限、费用、唯一目标和私有访问范围。复用站点不执行此流程。用户无需编辑 JSON。

1. 从本次官方 Sites 新建结果核对新站 project_id，以及本次新建的独立 D1 是否绑定为 DB。不得以数据库编号替代绑定名。
2. 在全新的独立部署目录创建 .openai/hosting.json。下方只展示结构。把占位符替换为本次核实的新站 ID，不复制旧站清单，不填任何密钥。

~~~json
{"project_id":"<新站实际ID>","d1":"DB","capabilities":["mcp"]}
~~~

3. 解析并核对清单。若仍有占位符、来源不明、字段缺失、权限或绑定不符、与当前官方要求冲突或成本不明，立即停止并报告，不猜测、不另建。只从项目 sites 目录原样复制 worker.mjs 和 build.mjs，与新生成的清单一同作为部署源。

4. 以独立部署目录根目录（含 worker.mjs、build.mjs 和 .openai/hosting.json）为工作目录，执行 node build.mjs。核对服务端入口 dist/server/index.js 与该目录的 worker.mjs 字节一致。构建失败、产物缺失或内容不符时停止，不部署。dist 为构建产物，不额外同步。密钥仅走 Sites 托管密钥设置。设备配对需要另外征得同意。

## 先试一次

Node.js 24+。从项目根目录执行 `node examples/sites-adapter.mjs`。示例只用内存数据库、模拟回调和虚构账户。它经过实际 Worker 的批准、订阅、读取、回写、确认清除逻辑。模拟环境不验证 Sites 网关、真实签名接收端或 Dot 调度。需要面板时见 [Windows 指南](../sites/README.md)。

## 只需提供协议和固定路由

复制 [明信片示例](../examples/sites-adapter.mjs)，保留第二参数 lab 做离线开发。参考 [已有协议契约](adapters.md)。不需要修改核心或把平台密钥交给 Sites。

1. 为每个本机实例固定一个 adapter、account、peer。协议 name 与 adapter 一致。仅支持本人单设备、单私聊、单宿主。适配器是可信本机代码，不提供插件沙箱。
2. decode 同步验证已认证的入站事件，核对账号、联系人、私聊方向、类型、附件及稳定来源编号。拒绝返回 null。返回字段见示例。接入真实平台时还须自己实现接收端认证和防重放。不得把正文中的地址作为回复目标。
3. send 只向绑定联系人发纯文本，等待平台对应回执，返回非空字符串编号。失败或不明确时抛错。不要盲重试或用本地 UUID 冒充回执。可选同步 confirmed 钩子须幂等。只有核心接受回执且钩子成功才会请求清除。平台成功由可信适配器证明。
4. 实际启用前单独取得用户授权、评估平台条款，在 Windows 上完成 C14 站点、设备和订阅配置。关闭手动面板。用以下方式替换示例中的 lab，并移除模拟端答复及清理代码。此入口会使用已配置的服务凭据。不要将示例的虚构外发回执带入实际应用。

```js
import {createSitesEngine} from '../index.mjs'
import {setTimeout as wait} from 'node:timers/promises'

// binding, protocol, and incoming are supplied by the host.
const engine = await createSitesEngine({binding, protocol})
try {
  for await (const raw of incoming) {
    if (engine.closed) break
    if (!engine.receive(raw)) continue
    while (engine.done < engine.accepted && !engine.closed) {
      if (engine.confirmationDue.size) throw Error('review_required')
      await engine.tick()
      await wait(1500)
    }
    if (engine.closed || engine.confirmationDue.size) break
  }
} finally {
  if (!await engine.stop()) console.warn('review_required')
}
```

这是最小串行示意，宿主负责中止输入、断线、确认异常和退出。独立收取突发事件时可在 tick 间多次调用 receive 以合并。禁止空闲高频云端轮询。每条及合并结果最长 180 个 UTF-16 单位，换行计入长度，整条超限拒收，跨条超限拆批。保留原引擎默认上限 500。额外过滤规则见 [文本策略](../src/text-policy.mjs) 和 [设备](../sites/device.mjs)。

## 如何看懂站点响应

先分清网关、Worker 和业务结果。以下缺表情形来自 [内存 SQLite 专项测试](../test/c15.test.mjs)，不能据此断言真实 D1 的所有错误路径。正常使用不需要操作数据库。

| 观察 | 解释和下一步 |
|---|---|
| MCP 请求返回 401 | C16 中匿名或仅带站点服务授权的请求曾在到达 Worker 前被拒。核对本人登录及插件连接，服务凭据不能代替用户身份。 |
| `events/list` 返回事件 | 有身份且尚未绑定时允许发现，可能只生成一张空 `binding` 表，属于合法状态。不会抢先绑定。已有绑定时仅匹配的所有者可以发现。仍需另查订阅截止和面板状态。 |
| Worker 返回 403、`denied=true` | 尚未绑定时的受保护工具调用、无匹配设备的 `/device` 操作 `status` 均可被拒。申请配对的 `pair` 是独立写操作，不要用它探测状态。若已有配置突然被拒，先核对身份、设备、期限及站点完整性。 |
| HTTP 200 且有 `error` 或 `result.isError=true` | 业务未完成。已绑定但缺少 `device` 表时，合法格式的 `events/subscribe` 可返回 `-32601 Unavailable`，`c14_read` 可返回工具错误。两者也可能有其他原因。 |
| HTTP 503、`unavailable=true` | Worker 捕获未处理异常。表存在但缺必需列、查询和目录检查均不可用等情况可触发。保留记录，待服务恢复后先刷新。不能据此判定数据库一定损坏。 |

**已知例外（C15-r3 P3-2）**　[Worker](../sites/worker.mjs) 的 `lookup` 仅在查询失败后检查表目录。目标表不存在时按无记录处理。其他表仍在但缺少 `binding` 时，身份查询也可能返回 403。反过来，所有者绑定仍在且身份匹配时，`c14_identity_status` 即可返回 `matched=true`，无法证明设备或订阅可用。不要通过删除表、反复请求或重建数据库来验证推断。

## 故障与成本

- 面板仅用于手动自测，不自动加载第三方 JS。平台模式和手动模式互斥使用，禁止多进程同时运行。不要同时走隧道和 Sites。
- 平台模式在提交前独占写 pending.id。出现未决消息或无法证明已清除的旧记录时拒绝新实例，不能使用面板代为确认。先停止宿主，在目的平台核对是否收到、在本人站点核对状态。未完成核对时保留记录，不重发。若决定放弃恢复，先取消订阅并在站点断开，再清除本机配置。平台队列及最近 2048 个来源的去重窗口仍在内存中，重启后宿主需自行保留平台游标及核对记录。
- 面板和平台的区分防误操作，二者共享本机信任域。所有者仍可撤销设备。反向代理、真实 QQ 收发、平台账号认证、收费承诺和自动迁移均不包含在本版中。一个人只需一个私有 C14 站点。使用前核对本人套餐及 Sites 用量，勿自动开通额外服务。
- [备用隧道资料](d4-local.md) 和原有 V8 本机实验保留。它们未完成真实 Dot 对接，不会自动切换。

## English quick reference

Run `node examples/sites-adapter.mjs` offline. Implement a trusted protocol with a fixed binding, synchronous decode and receipt-backed send. See [the adapter contract](adapters.md). Keep the injected lab for testing. Omitting it selects the Windows device and requires a separately approved private C14 deployment. Never run a panel and adapter concurrently. Only a confirmed platform receipt permits erasure. Stop on uncertainty and reconcile before restart. No bundled platform credentials or transport, no cross-restart exactly-once guarantee.

## C14.1 恢复边界

- 每站点一个订阅槽。取消操作与代次递增同事务，任何在旧代次开始验证的握手都不能再提交。只删除匹配的订阅。并发验证即使指向不同地址也可能需要重新发起。已发出的回调无法撤回。
- 提交清除时，原有去重标记、带前缀的清除凭证和消息清空同事务写入。凭证绑定设备密钥摘要、授权截止时刻、消息 ID 和手动/平台模式。有效期不超过设备授权。只存摘要和到期时间。旧版单独的去重记录不足以解除核对锁。
- 清理阶段只有平台已确认后才调用 forget。Sites 最长等待 18 秒。响应丢失时仅查询 receipt，启动时或面板刷新时也可核对。远端无待处理消息且匹配清除凭证才可移除对应标记。无法证明就停止，不自动重发。单宿主约束仍适用。
- Worker 在读取前检查设备与站点管理请求的头部条件。实际正文上限 16384 字节，缺少长度头仍按流计数。到达 Worker 后，`server/discover`、`initialize`、`ping`、`tools/list` 只返回元数据。私有网关可以先行拒绝匿名请求。事件发现遵循上表规则，工具执行和订阅需要匹配的所有者身份。
