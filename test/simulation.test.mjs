import test from 'node:test'
import assert from 'node:assert/strict'
import {createSimulation,defaults,parseConfig} from '../index.mjs'

function session(t,options={},respond){
  const s=createSimulation({maxWaitMs:0,...options},respond)
  t.after(()=>s.close())
  return s
}
test('configuration is immutable and strictly bounded',()=>{
  assert.deepEqual(parseConfig(),defaults)
  assert.ok(Object.isFrozen(parseConfig()))
  for(const bad of [null,[],true,{server:'ignored'},{maxBatch:6},{maxBatch:0},{capacity:17},
    {capacity:1.5},{maxWaitMs:-1},{maxWaitMs:2601},{latencyMs:2001},{fault:'other'},
    {reply:'验证码'},{reply:'a'.repeat(301)},JSON.parse('{"__proto__":{"capacity":99}}')]){
    assert.throws(()=>parseConfig(bad),/invalid_/)
  }
})
test('FIFO, batch size, capacity and replay suppression across turns',async t=>{
  const s=session(t,{maxBatch:2,capacity:3},text=>text.replaceAll('\n','/'))
  for(const n of [1,2,3])assert.ok(s.receive(n,'p'+n))
  assert.equal(s.receive(4,'full'),false)
  assert.deepEqual(await s.drain(),['p1/p2','p3'])
  assert.equal(s.receive(1,'replay'),false)
  assert.ok(s.receive(4,'next'))
  assert.deepEqual(await s.drain(),['next'])
  assert.deepEqual(await s.drain(),[])
  assert.equal(s.stats().confirmed,3)
})
test('concurrent simulations isolate input, output and counters',async t=>{
  const a=session(t,{reply:'A'}),b=session(t,{reply:'B'})
  assert.ok(a.receive(1,'hello'))
  assert.ok(b.receive(1,'hello'))
  assert.deepEqual(await Promise.all([a.drain(),b.drain()]),[['A'],['B']])
  assert.equal(a.stats().accepted,1)
})
test('lost submit response queries the committed result once',async t=>{
  const s=session(t,{fault:'lost-submit'})
  s.receive(1,'hello')
  assert.deepEqual(await s.drain(),[defaults.reply])
  assert.deepEqual(s.stats(),{accepted:1,filtered:0,confirmed:1,submits:1,queries:1,deliveries:1,failed:false})
})
test('missing recipient receipt halts the queue without resending',async t=>{
  const s=session(t,{fault:'lost-receipt',maxBatch:1})
  s.receive(1,'first')
  s.receive(2,'next')
  await assert.rejects(s.drain(),/review_required/)
  await assert.rejects(s.drain(),/closed/)
  assert.throws(()=>s.receive(3,'later'),/closed/)
  await s.close()
  assert.equal(s.stats().deliveries,1)
  assert.equal(s.stats().confirmed,0)
  assert.equal(s.stats().submits,1)
})
test('sensitive input and invalid IDs do not reach the responder',async t=>{
  const s=session(t)
  for(const [id,text] of [[1,'密码'],[2,'x'.repeat(501)],[3,''],[0,'test'],[1.5,'test']]){
    assert.equal(s.receive(id,text),false)
  }
  assert.deepEqual(await s.drain(),[])
  assert.equal(s.stats().submits,0)
})
test('unsafe response fails closed and does not expose the reply',async t=>{
  const s=session(t,{},()=>'验证码')
  s.receive(1,'ok')
  await assert.rejects(s.drain(),/^Error: invalid_reply$/)
  assert.equal(s.stats().deliveries,0)
})
test('drain is exclusive and close waits for completion exactly once',async t=>{
  const s=session(t,{latencyMs:30})
  s.receive(1,'hi')
  const pending=s.drain()
  assert.throws(()=>s.receive(2,'busy'),/busy/)
  await assert.rejects(s.drain(),/busy/)
  const done=s.close()
  assert.equal(s.close(),done)
  assert.deepEqual(await pending,[defaults.reply])
  assert.equal(await done,true)
  assert.throws(()=>s.receive(3,'closed'),/closed/)
})
test('custom responder failures do not echo application errors',async t=>{
  const s=session(t,{},()=>{throw Error('internal')})
  s.receive(1,'hello')
  await assert.rejects(s.drain(),/^Error: responder_failed$/)
})
