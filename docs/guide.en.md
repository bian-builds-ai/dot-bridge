# Configuration and API

[Home](../README.en.md) · [简体中文](guide.zh-CN.md)

## Interactive simulation

Run `node simulate.mjs` from the project root. Enter one fictional message per line and a blank line to process the turn. Both `/exit` and end of input flush pending messages before exit. Processing begins on demand, so the batching timer will never send messages while you type.

Run `node simulate.mjs examples/recovery.json` to simulate a missing submission response. Enter two short lines and a blank line. Expect one reply and a count of 1 for each of submits, queries, deliveries and confirmed. Counts accumulate across turns. The CLI prints prompts and fixed replies in Chinese.

Copy [the example](../examples/recovery.json) to demo.local.json and run `node simulate.mjs demo.local.json`. Use a UTF-8 JSON object. Every field is optional. The parser rejects unknown fields, out-of-range values and replies blocked by the text policy. There are no account, endpoint or credential fields.

| Field | Default | Accepted values |
|---|---|---|
| maxBatch | 5 | 1–5 messages per batch. Combined text, including newlines, is limited to 500 UTF-16 code units |
| maxWaitMs | 2600 | 0–2600 ms from first enqueue. Zero removes extra wait during processing |
| capacity | 16 | 1–16 outstanding messages. Further input is rejected until space is available |
| latencyMs | 0 | 0–2000 ms of simulated delay per submission |
| reply | 已收到模拟消息。 | Fixed reply up to 300 UTF-16 code units |
| fault | none | none, lost-submit or lost-receipt |

With `lost-submit` the simulator looks up the first result by ID after a lost response. To try `lost-receipt`, edit the copy, start a new session, enter one message and a blank line. The recipient gets the message but the receipt is lost. The CLI exits with code 1. The module raises `review_required` with deliveries at 1 and confirmed at 0. Do not replay automatically.

## Module interface

See the [runnable example](../README.en.md) and [exports](../index.mjs). Each `createSimulation(config, respond)` call owns independent in-memory state. The optional trusted callback takes the merged text and must return a string synchronously. Both input and output are filtered. Filtering cannot detect every secret.

| Method | Contract |
|---|---|
| receive(id, text) | Returns a boolean. Use unique integer IDs from 1 to 2147483647. The last 2048 accepted IDs are remembered. Duplicates, invalid input and overflow return false |
| await drain() | Returns replies for the turn. Concurrent receive or drain calls fail with busy |
| stats() | Counts accepted messages, text rejections, submits, queries, inbox writes and receipts. filtered excludes other rejection reasons. failed indicates a halted session |
| await close() | Releases resources. Safe to repeat. Drain first to process queued input. Close after failure |

The module also exports createEngine, createLocalConnector, onebotProtocol, defaults, parseConfig, Engine, Bridge, QueuedBridge, onebot11 and official. The optional fifth Engine argument accepts maxBatch, maxWaitMs and capacity. Low-level adapters require trusted, authenticated transports supplied by the caller. See the [connector contract](contract.md).

## Source and testing

Start with [demo.mjs](../demo.mjs) and [Engine](../src/engine.mjs). The [fixtures](../fixtures/) directory contains simulated events and inboxes. Run `node --test` with standard Node.js 24 settings. The optional Node permission model can disable fsync, which affects recovery and lease tests.
