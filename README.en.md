# Dot Bridge · Windows v0.3.0-beta.1

[Beta release notes](RELEASE.md) · Start with 从这里开始.html in the Windows ZIP. The guide is in Chinese. The source commands below refer to the source archive.

Source available under [MITNC-1.0](LICENSE). Restrictions apply to Anthropic and related parties. This beta has been tested offline only.

[简体中文](README.md) · **English**　｜　[Configuration & API](docs/guide.en.md) · [Recovery example](examples/recovery.json) · [Tests](test/)

**Start offline** · With [Node.js 24+](https://nodejs.org/), run `node examples/sites-adapter.mjs` or `.\start.cmd --check` on Windows. Double-clicking [start.cmd](start.cmd) opens the guide for first use or the panel for a configured device. Initial deployment requires local Codex with Sites access. See [adapter integration](docs/sites.md) and the [optional Windows setup (Chinese)](sites/README.md). No QQ client is bundled.

![Dot Bridge · two messages merge into one confirmed reply](docs/assets/cover.svg)

**Two chat messages become one request. If the receipt goes missing, should you send it again?**

Dot Bridge includes an offline simulator for chat and agent integrations. Inject a failure and watch the queue decide when to look up a result and when to stop delivery.

**C17 offline preview** · Node.js 24+ · No third-party dependencies · No credentials

If delivery is uncertain, keep the pending record and check the original destination before taking action. See the [Site response notes](docs/sites.md) and [redacted acceptance template (Chinese)](docs/acceptance.md).

> Examples use in-memory simulations. They do not connect to QQ, ChatGPT or any live service. This is an independent project.

The [offline V8 connector](docs/v8.md) supports optional SQLite files. Run `node examples/v8-offline.mjs` to simulate signed subscriptions and batch replies in memory.

The [MCP HTTP demo](docs/v8-http.md) and the full test suite require loopback access.

[Windows tunnel-client local proxy check (Chinese)](docs/d4-local.md)

[Local agent preflight](docs/d3-local.md) · [Official SDK checks](docs/v8-sdk.md) · [Standalone service and process checks](docs/v8-local.md) · [Synthetic OAuth](docs/v8-oauth.md) · Run `node examples/v8-oauth.mjs` to exercise PKCE, rotation and revocation.

## Quick start

Run this from the project root. No install step is required.

```sh
node demo.mjs
```

The CLI prints Chinese text. The [demo](demo.mjs) asks how many stars you get by adding two to three, then deliberately repeats the first message.

```text
模拟来信 · 今天有三颗星星
模拟来信 · 再加两颗，一共有几颗？
模拟回信 · 一共有五颗星星。
通过 · 2 条来信合并为 1 次提交，1 次重复被拦截，1 条回复送达指定模拟联系人。
```

The final line confirms that two messages produced one submission, one duplicate was rejected and one reply reached the intended simulated recipient.

### Lose a response on purpose

```sh
node simulate.mjs examples/recovery.json
```

Enter two short fictional messages on separate lines, then submit a blank line. The mock service accepts the first submission but drops the response. Look for these cumulative counters.

| submits | queries | deliveries | confirmed |
|---:|---:|---:|---:|
| 1 request | 1 lookup | 1 inbox write | 1 receipt |

Enter `/exit` to process the remaining input and quit. Run `node simulate.mjs` for a session without injected failures or `node --test` for the offline suite.

## Custom platforms

Run `node examples/custom-adapter.mjs` to exercise the same core with a synthetic Slack-style DM. This [example](examples/custom-adapter.mjs) merges two messages and checks a reply through the local connector.

See the [adapter contract and V8 design](docs/adapters.md). Supply your own platform transport.

The optional [Windows Sites setup guide (Chinese)](sites/README.md) uses the C14 protocol. In C16, Codex assisted with a fresh private Site using C15-r3 and one round trip between an existing Dot and a simulated platform. C17 validation is offline only. Live QQ messaging remains unverified for this release.

## How delivery works

![Input passes through a filter and memory queue to the responder, simulated inbox and receipt check](docs/assets/flow.svg)

The [text policy](src/text-policy.mjs) and [engine](src/core.mjs) check content, sender and message IDs. The [queue](src/queued-bridge.mjs) batches messages in order. The [simulator](src/simulation.mjs) generates a reply, writes it to one bound inbox and checks the receipt.

| Failure | Recovery |
|---|---|
| The responder accepted the request but its response was lost | Look up the result by its original ID to avoid another submission |
| The inbox received the reply but its receipt was lost | Stop for review to avoid sending the reply again |

Reproduce either case with [JSON settings](docs/guide.en.md). The simulator keeps its queue, receipts and deduplication window only for the current session.

## Use as a module

Save this as `example.local.mjs` in the project root and run `node example.local.mjs`.

```js
import { createSimulation } from './index.mjs'

const sim = createSimulation({ maxWaitMs: 0 }, text => text.replaceAll('\n', ' / '))
try {
  sim.receive(1, 'Good morning')
  sim.receive(2, 'Sunny today')
  console.log(await sim.drain()) // ['Good morning / Sunny today']
} finally {
  await sim.close()
}
```

[API and limits](docs/guide.en.md) · [Module exports](index.mjs) · [Failure scenarios](test/simulation.test.mjs)

## Data and licensing

Use fictional messages only. Terminal history may retain output. Some restart tests create temporary SQLite files. The lower-level persistent queue can store message text and identifiers on disk.

See [LICENSE](LICENSE) for the applicable permissions and exclusions.
