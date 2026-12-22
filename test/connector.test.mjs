import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createLocalConnector} from '../index.mjs'

test('event capability is local, read before reply, write once, then forget',async()=>{
  const {call,responder:r,close}=createLocalConnector()
  const other=createLocalConnector()
  const id=randomUUID(),request={op:'submit',id,text:'hello'}
  await call(request)
  const {eventId}=r.event()
  assert.notEqual(eventId,id)
  assert.throws(()=>other.responder.read(eventId),/unavailable/)
  assert.throws(()=>r.reply(eventId,'hi'),/unread/)
  assert.equal(r.read(eventId),'hello')
  assert.throws(()=>r.reply(eventId,'验证码'),/blocked/)
  r.reply(eventId,'hi')
  assert.throws(()=>r.reply(eventId,'again'),/unavailable/)
  assert.equal((await call({op:'query',id})).answer,'hi')
  assert.equal((await call({op:'forget',id})).state,'erased')
  assert.equal((await call(request)).state,'failed')
  assert.equal(r.event(),null)
  close();other.close()
  await assert.rejects(call({op:'status'}),/closed/)
})
test('same operation is idempotent and no bulk action is available',async()=>{
  const {call,responder,close}=createLocalConnector()
  const id=randomUUID(),req={op:'submit',id,text:'hello'}
  await call(req)
  const event=responder.event()
  await call(req)
  assert.deepEqual(responder.event(),event)
  await assert.rejects(call({...req,text:'changed'}),/id_conflict/)
  await assert.rejects(call({...req,id:randomUUID()}),/busy/)
  await assert.rejects(call({op:'forget',id}),/pending/)
  await assert.rejects(call({op:'clear'}),/unsupported_operation/)
  close()
})
test('expired item releases slot without replay or late reply',async()=>{
  let now=1
  const {call,responder:r,close}=createLocalConnector({ttlMs:10,clock:()=>now})
  const id=randomUUID(),req={op:'submit',id,text:'hello'}
  await call(req)
  const {eventId}=r.event()
  r.read(eventId)
  now=11
  assert.throws(()=>r.reply(eventId,'late'),/unavailable/)
  assert.equal((await call(req)).state,'failed')
  assert.equal((await call({...req,id:randomUUID()})).state,'pending')
  close()
})
