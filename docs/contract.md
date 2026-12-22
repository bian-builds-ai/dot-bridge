# 连接器契约 / Connector contract

[平台接口 / Platform API](adapters.md) · [独立示例 / Standalone example](../examples/mock-connector.mjs) · [故障测试 / Fault tests](../test/lifecycle.test.mjs)

运行 `node examples/mock-connector.mjs`。示例让响应方保存结果后模拟丢失回执。核心使用同一个 UUID 查询，向模拟联系人交付一次，再按编号清理。整个过程离线运行。

Run `node examples/mock-connector.mjs` to simulate a lost submit acknowledgement. The engine queries the same UUID, delivers once to a synthetic recipient and forgets only that turn. All operations stay in memory.

## 数据与状态 / Data and states

`createEngine({binding, protocol, call, notify, options, requestTimeoutMs})` 每个实例服务单一路由。所有长度按 JS 字符串的 UTF-16 码元计算，字符串必须非空白。正文和回复还要通过[文本过滤](../src/text-policy.mjs)。

Use one trusted instance per route. Lengths count UTF-16 code units. Strings must contain non-whitespace text. The text policy also applies to messages and replies.

| 字段 / Field | 约束 / Rule |
| --- | --- |
| source | 稳定来源编号 / stable source ID, ≤ 128 |
| text | 单条或换行合并后 / single or joined with LF, ≤ 500 |
| answer | 发往平台 / outbound ≤ 300. 低层 Bridge 解析 / low-level Bridge parsing ≤ 600 |
| send receipt | 平台确认编号 / verified remote ID ≤ 256 |
| expiresAt | Unix ms, 自接收起最多 / at most 240000 ms from receipt |

`call(req, signal)` 接收只读请求和 AbortSignal，返回对象或 Promise。除可选 status 外，响应须含与请求完全一致的 id。不要用平台来源编号或响应方 eventId 替换请求 UUID。

The request is read-only. Return a value or promise. Echo the exact request UUID except for optional status. Keep source IDs, request UUIDs and responder event IDs distinct.

| 请求 / Request | 结果 / Result |
| --- | --- |
| `{op:'status'}` | 仅模拟器辅助检查 / optional fixture probe, `{state:'ready',busy:boolean}` |
| `{op:'submit',id,text}` | 同号同文幂等，异文拒绝 / idempotent for identical text, reject changes. `pending`, `complete`, `failed` |
| `{op:'query',id}` | 同上，另允许 / same plus `absent` only if never accepted. 仅此时按原 UUID 再提交 / only then resubmit the same UUID |
| `{op:'forget',id}` | 仅接受 / accept only `{id,state:'erased'}`. 已清理应幂等返回 / repeat safely |

- `pending` 等待约 750 ms 后由宿主再次 tick 查询。/ Poll on a host tick after 750 ms.
- `complete` 必须有 / requires `{id,state:'complete',ack,answer,sent,opened,replied}`, integer ack 200–299, safe integer milliseconds `sent ≤ opened ≤ replied`. 连接器完成后仍需平台回执。/ The platform must still acknowledge delivery.
- `failed` 停止并核对。失效或已清理的 UUID 不得以 absent 复活。/ Stop for review. Retired IDs must never become absent.

## 生命周期 / Lifecycle

- submit、query 仅对 Error.message 为 `transient`、`busy`、`disconnected`、`not_active` 的异常退避，连续最多 36 次，从 800 ms 倍增至 6000 ms。成功步骤清零。内部 hold 暂停当前步骤。其他错误停止，宿主应捕获并调用 stop。forget 仅对上述四类错误由 maintain 在至少 15 秒后单项重试，其他错误或回执不匹配会关闭实例并保留待核对记录。
- requestTimeoutMs 是顶层整数，范围 1–240000 ms，默认 240000。submit 和 query 同时受批内最早期限约束，退避不延长期限。墙钟和单调计时取先到者。forget 默认上限 3000 ms。连接器可用 call.cleanupTimeoutMs 指定 1–18000 ms，仍受 requestTimeoutMs 限制。Sites C14.1 使用 18000 ms。超时或停止会通知进行中的 submit/query 取消，无法撤销对端已执行的操作。平台 send 最长等待 45 秒，结果不明时禁止自动重发。
- 同步 decode、validateReply 和 confirmed 不接受 Promise。notify 用于观测，抛错只计入 notificationErrors。事务提交后按输入数增加 done，按批增加 sent。confirmed(id) 抛错后暂停接收和处理，宿主可查看 engine.confirmationDue，核实后在停机前调用 engine.retryConfirmation(id)。此方法只重试幂等本地确认，成功后安排 forget，绝不重发平台消息。
- stop() 返回同一 Promise，拒绝新消息并等待已发出的平台请求和清理任务。false 表示需要核对。停机后查看冻结的 stopReport，其中 unfinishedInputs、pendingIds、uncertainIds、confirmationIds、cleanupDue 和 finalizeFailed 可重叠，不能相加。未完成输入不保证未发送。报告不含正文，随进程退出消失。

- For submit and query, throw Error with message `transient`, `busy`, `disconnected` or `not_active` to request backoff. Allow 36 consecutive retries, doubling from 800 ms up to 6000 ms. A successful step resets the count. Internal hold suspends a step. Catch fatal errors and call stop. For forget, maintain retries these four errors individually after at least 15 seconds. Other errors or mismatched receipts close the engine for review.
- Top-level requestTimeoutMs is an integer from 1 to 240000 ms, default 240000. Submit and query honor the earliest member expiry across wall and monotonic time, including backoff. Forget defaults to 3000 ms. A connector may set call.cleanupTimeoutMs (1–18000 ms, still capped by requestTimeoutMs). Sites C14.1 uses 18000 ms. Observe cancellation on timeout or stop. Remote effects may already have occurred. Platform send waits up to 45 seconds. Never replay an uncertain delivery.
- decode, validateReply and confirmed are synchronous. Observer failures increment notificationErrors. After commit, done counts inputs and sent counts batches. A failed confirmed(id) blocks intake and progress. Inspect engine.confirmationDue and call engine.retryConfirmation(id) before stop after review. Only the idempotent local hook runs again, followed on success by forget.
- stop() shares one promise, blocks new inputs and waits for outstanding sends and cleanup. False requires review. The frozen stopReport has overlapping unfinishedInputs, pendingIds, uncertainIds, confirmationIds, cleanupDue and finalizeFailed. An unfinished input may have been delivered. The report contains no message text and lasts only in memory.

## 停机快照 / Shutdown snapshot

请在 await engine.stop() 后读取 engine.stopReport。编号均为内部 UUID，数组和批次对象也被冻结。以下字段描述不同阶段，不能据此自动重发。仅凭 UUID 无法恢复正文。

Read engine.stopReport after awaiting engine.stop(). All IDs are internal UUIDs. Arrays and batch objects are frozen. These fields describe different stages. Never use them alone to replay a message or reconstruct content.

| 字段 / Field | 含义 / Meaning |
| --- | --- |
| unfinishedIds | 按接收顺序列出尚未完成本地事务清理的输入，长度等于 unfinishedInputs / inputs awaiting local finalization in arrival order, including uncertain deliveries |
| unsentIds | unfinishedIds 中从未调用连接器 submit 的输入，含未提交批次的所有成员 / unfinished inputs never passed to submit, including every member of an unsubmitted batch |
| pendingIds | 已调用 submit 且尚未取得匹配清理回执的请求，可能已交付 / requests submitted without a matched erasure receipt, possibly already delivered |
| pendingBatches | 每个 pendingIds 条目对应一个 `{requestId,inputIds}`，保留批内顺序，直到清理确认 / one entry per pending request with ordered input IDs, retained through confirmation and cleanup |
| pendingNotifications | 快照时仍未结算的观测回调数，不触发人工核对 / outstanding observer calls at snapshot time, no review required solely for these |

两条合并输入 A、B 提交后，C 仍在排队。若 A、B 尚未完成，unfinishedIds 为 [A,B,C]，unsentIds 为 [C]，pendingIds 为 [A]，批次 A 包含 [A,B]。若随后平台确认且本地清理事务已提交，但 forget 尚未成功，A、B 仅从未完成列表移除，批次关联仍保留。

For submitted inputs A and B with C queued, unfinishedIds is [A,B,C], unsentIds is [C], pendingIds is [A] and batch A contains [A,B]. After platform acknowledgement and local commit, A and B leave unfinishedIds. Their batch remains until forget succeeds.

notify 可同步返回或返回 Promise。停机不会等待观测回调。notificationErrors 只统计快照时已观察到的异常。迟到的拒绝会更新 engine.notificationErrors 和 engine.pendingNotifications，冻结报告保持不变。

notify may return synchronously or return a promise. Shutdown never waits for observers. notificationErrors counts failures observed by snapshot time. Late rejections update engine.notificationErrors and engine.pendingNotifications while the frozen report stays unchanged.

## 去重与 E4 设计边界 / Deduplication and E4 design

当前 createEngine 在内存中保留最近 2048 个已接收的 source。窗口内即使正文变化也返回 false，不刷新顺序。旧任务清理且编号被挤出后可重新入队，重启也会丢失窗口。本地连接器另存已退休 UUID 至 close。低层 Bridge 和 QueuedBridge 可使用文件数据库，不能单独恢复整个内存引擎。

The engine remembers the last 2048 accepted sources in insertion order. Replays, including changed bodies, return false without refreshing the window. Completed, removed jobs can re-enter after eviction or restart. The local fixture keeps retired UUIDs until close. File-backed Bridge and QueuedBridge alone cannot restore engine state.

[V8 离线连接器](v8.md) 已实现独立 SQLite 存储、批次恢复、租约、防重及回执确认。直接接线需 includeBatch 和同步 acknowledgeDelivery 回调。V8 的 complete 仅表示已生成回复，未登记匹配的平台回执时禁止提前 forget。过期、撤销、保留期和人工核对规则见连接器文档。通用核心仍在内存中运行。

The [offline V8 connector](v8.md) now persists submitted batches, leases, deduplication records and receipt digests in SQLite. Wire it with includeBatch and synchronous acknowledgeDelivery. A complete result alone cannot authorize forget. See the connector guide for expiry, revocation and review. The generic engine remains in memory.
