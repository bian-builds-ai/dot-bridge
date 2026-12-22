import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'
import { Engine } from './src/engine.mjs'
import { binding, event, SimLink } from './fixtures/ob-simulator.mjs'

// The simulated recipient has a separate in-memory inbox.
const inbox = new DatabaseSync(':memory:')
const lines = ['今天有三颗星星', '再加两颗，一共有几颗？']
const answer = '一共有五颗星星。'
const calls = []
async function reply(req) {
  calls.push(req.op)
  if (req.op === 'forget') return {id:req.id,state:'erased'}
  assert.equal(req.op, 'submit')
  assert.equal(req.text, lines.join('\n'))
  const now = Date.now()
  return {id:req.id, state:'complete', ack:200, answer, sent:now, opened:now, replied:now}
}
const engine = new Engine(binding, new SimLink(inbox), reply)
try {
  const frame = (id, text) => event(id, [{type:'text', data:{text}}])
  for (const [i, text] of lines.entries()) {
    assert.equal(engine.receive(frame(i+1, text)), true)
    console.log('模拟来信 ·', text)
  }
  assert.equal(engine.receive(frame(1, lines[0])), false)
  const deadline = Date.now()+5000
  while (engine.done < lines.length && Date.now() < deadline) {
    await engine.tick()
    if (engine.done < lines.length) await wait(25)
  }
  assert.equal(engine.done, lines.length)
  const rows = inbox.prepare('SELECT target, content FROM ob_box').all()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].target, binding.peer)
  assert.equal(rows[0].content, answer)
  console.log('模拟回信 ·', rows[0].content)
} finally {
  try { assert.equal(await engine.stop(), true) } finally { inbox.close() }
}
assert.deepEqual(calls,['submit','forget'])
console.log('通过 · 2 条来信合并为 1 次提交，1 次重复被拦截，1 条回复送达指定模拟联系人。')
