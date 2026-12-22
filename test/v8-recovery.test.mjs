import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID,randomBytes} from 'node:crypto'
import {mkdtempSync,readdirSync,unlinkSync,rmdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {execFileSync} from 'node:child_process'
import {fixture} from '../fixtures/v8-demo.mjs'
import {binding,message,slackDM} from '../fixtures/slack-dm.mjs'
import {createEngine} from '../index.mjs'

const submit=()=>({op:'submit',id:randomUUID(),text:'test message'})
const query=id=>({op:'query',id})
const forget=id=>({op:'forget',id})
const event=f=>JSON.parse(f.frames.at(-1).body).eventId
const read=(f,eventId)=>f.tool('read_event',{eventId})
const reply=(f,eventId)=>f.tool('reply_event',{eventId,text:'answer'})
const resume=f=>f.server.resumePending(f.issue(['resume']))
const ack=(f,id,receipt='receipt-private')=>f.server.acknowledgeDelivery(f.issue(['delivery']),{binding,id,receipt})
function disk(t,options={}){
  const dir=mkdtempSync(join(tmpdir(),'v8-resume-'))
  const path=join(dir,'state.sqlite'),key=randomBytes(32)
  const open=()=>fixture({path,key,...options})
  let f=open()
  t.after(()=>{
    f.close()
    for(const name of readdirSync(dir))unlinkSync(join(dir,name))
    rmdirSync(dir)
  })
  return {path,key,f,reopen(){f.close();return f=open()}}
}
async function complete(f){
  const q=submit()
  await f.call(q)
  await f.dispatch()
  assert.ok((await read(f,event(f))).result)
  assert.ok((await reply(f,event(f))).result)
  return q.id
}
for(const opened of [false,true])test('cold resume without saved event id, opened='+opened,async t=>{
  const d=disk(t)
  async function before(f){
    await f.subscribe()
    await f.call(submit())
    await f.call(submit())
    assert.equal(await f.dispatch(),'delivered')
    if(opened)assert.ok((await read(f,event(f))).result)
    f.frames.length=0
  }
  await before(d.f)
  const g=d.reopen()
  const phase=opened?'awaiting_reply':'awaiting_read'
  assert.equal(await g.dispatch(),phase)
  const [first,tail]=g.recover()
  assert.equal(first.phase,phase)
  assert.equal(tail.phase,'queued')
  assert.equal((await g.call({op:'status'})).head.phase,phase)
  assert.equal((await g.call(query(first.id))).phase,phase)
  const restored=resume(g)
  assert.equal(restored.phase,phase)
  assert.ok(restored.eventId)
  assert.ok(!JSON.stringify([g.recover(),await g.call(query(first.id))]).includes(restored.eventId))
  for(const grant of [g.host,g.worker,g.user,g.issue(['resume'],{route:'wrong'})]){
    assert.throws(()=>g.server.resumePending(grant),/denied/)
  }
  assert.ok((await g.tool('read_event',{eventId:restored.eventId},g.issue(['resume']))).error)
  if(!opened)assert.ok((await read(g,restored.eventId)).result)
  assert.ok((await reply(g,restored.eventId)).result)
  assert.equal(g.frames.length,0)
  assert.equal(await g.dispatch(),'delivered')
  assert.notEqual(event(g),restored.eventId)
})
test('completed answer survives unconfirmed forget and restart, receipt authorizes only one request',async t=>{
  const d=disk(t),f=d.f
  await f.subscribe()
  const id=await complete(f)
  await assert.rejects(f.call(forget(id)),/unconfirmed/)
  const g=d.reopen()
  assert.equal((await g.call(query(id))).answer,'answer')
  const proof={binding,id,receipt:'receipt-private'}
  assert.throws(()=>g.server.acknowledgeDelivery(g.host,proof),/denied/)
  assert.throws(()=>g.server.acknowledgeDelivery(g.issue(['delivery']),{...proof,binding:{...binding,peer:'other'}}),/wrong_route/)
  assert.throws(()=>ack(g,id,''),/invalid_receipt/)
  ack(g,id)
  const h=d.reopen()
  ack(h,id)
  assert.throws(()=>ack(h,id,'other'),/receipt_conflict/)
  assert.equal(h.recover()[0].phase,'confirmed')
  assert.equal((await h.call(query(id))).state,'failed')
  assert.equal((await h.call(forget(id))).state,'erased')
  assert.equal((await h.call(query(id))).state,'failed')
  assert.throws(()=>ack(h,'bad'),/invalid_request/)
  const second=await complete(h)
  assert.throws(()=>ack(h,second),/receipt_conflict/)
  assert.equal(readFileSync(d.path).includes(Buffer.from('receipt-private')),false)
})
test('review window never extends send rights, survives restart and ends before tombstone',async t=>{
  let now=1000
  const d=disk(t,{clock:()=>now,settings:{eventTtlMs:1000,reviewTtlMs:2000}})
  await d.f.subscribe()
  const id=await complete(d.f)
  now=2000
  const g=d.reopen(),review=g.issue(['review'])
  assert.equal(g.recover()[0].phase,'review_only')
  assert.equal(g.recover()[0].reviewEnd,4000)
  assert.equal((await g.call(query(id))).state,'failed')
  assert.equal(g.server.inspectReply(review,id).answer,'answer')
  assert.throws(()=>g.server.inspectReply(g.host,id),/denied/)
  assert.equal(await g.dispatch(),'idle')
  await assert.rejects(g.call(forget(id)),/unconfirmed/)
  now=4000
  assert.throws(()=>g.server.inspectReply(review,id),/unavailable/)
  assert.equal(g.recover()[0].state,'failed')
  now=1200
  assert.equal((await g.call(query(id))).state,'failed')
  const db=new DatabaseSync(d.path,{readOnly:true})
  try{assert.equal(db.prepare('SELECT payload FROM turns WHERE id=?').get(id).payload,null)}
  finally{db.close()}
})
test('withdrawal clears review content and responder recovery immediately',async t=>{
  const {f}=disk(t)
  await f.subscribe()
  const id=await complete(f)
  await f.call(submit())
  assert.equal(resume(f),null)
  await f.dispatch()
  await f.unsubscribe()
  assert.throws(()=>resume(f),/not_active/)
  await f.subscribe()
  assert.equal(resume(f),null)
  assert.throws(()=>f.server.inspectReply(f.issue(['review']),id),/unavailable/)
})
test('valid notifications produce no response and cannot perform writes',async t=>{
  const {f}=disk(t)
  await f.subscribe()
  const id=await complete(f)
  for(const method of ['notifications/initialized','notifications/cancelled','notifications/progress','unknown','events/unsubscribe']){
    const {name,arguments:args,delivery:{mode,url}}=f.subscription()
    const params={name,arguments:args,delivery:{mode,url}}
    assert.equal(await f.server.rpc(f.user,{jsonrpc:'2.0',method,params}),undefined)
  }
  assert.equal((await f.call(query(id))).state,'complete')
  assert.equal((await f.rpc('unknown')).error.code,-32601)
  assert.ok((await f.server.rpc(f.user,{method:'unknown'})).error)
})
for(const status of [200,503])test('reading before callback '+status+' prevents redispatch and permits resumption',async t=>{
  const gate=Promise.withResolvers()
  const d=disk(t,{wire:(_,data)=>data.eventId?gate.promise:{status:200,challenge:data.challenge}})
  const f=d.f
  await f.subscribe()
  await f.call(submit())
  const pending=f.dispatch()
  assert.ok((await read(f,event(f))).result)
  gate.resolve({status})
  assert.equal(await pending,'already_read')
  const g=d.reopen()
  assert.equal(await g.dispatch(),'awaiting_reply')
  assert.ok((await reply(g,resume(g).eventId)).result)
  assert.equal(g.frames.length,0)
})
for(const [status,expected] of [[401,'revoked'],[403,'revoked'],[408,'retry'],[429,'retry'],[302,'failed']]){
  test('callback '+status+' returns '+expected,async t=>{
    const {f}=disk(t,{wire:(_,data)=>data.eventId?{status}:{status:200,challenge:data.challenge}})
    await f.subscribe()
    await f.call(submit())
    assert.equal(await f.dispatch(),expected)
    if(expected==='retry')assert.equal(await f.dispatch(),'backoff')
    if(expected==='revoked')assert.equal((await f.call({op:'status'})).state,'inactive')
  })
}
test('callback timeout aborts and schedules backoff',{timeout:2000},async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  let signal
  const {f}=disk(t,{wire:(frame,data)=>{
    if(!data.eventId)return {status:200,challenge:data.challenge}
    signal=frame.signal
    return new Promise(()=>{})
  }})
  await f.subscribe()
  await f.call(submit())
  const pending=f.dispatch()
  t.mock.timers.tick(3000)
  assert.equal(await pending,'retry')
  assert.ok(signal.aborted)
  assert.equal(await f.dispatch(),'backoff')
})
test('lost fourth lease retires head explicitly and next dispatch progresses',async t=>{
  let now=1000
  const d=disk(t,{clock:()=>now,wire:(_,data)=>data.eventId?{status:503}:{status:200,challenge:data.challenge}})
  const f=d.f
  await f.subscribe()
  await f.call(submit())
  await f.call(submit())
  for(const ms of [1000,2000,4000]){
    assert.equal(await f.dispatch(),'retry')
    now+=ms
  }
  // Revoke only the worker grant during finish, leaving the last lease unresolved.
  const final=f.dispatch()
  f.grants.delete(f.worker)
  await assert.rejects(final,/denied/)
  const h=d.reopen()
  assert.equal(await h.dispatch(),'leased')
  now+=5001
  assert.equal(await h.dispatch(),'failed')
  assert.equal((await h.call({op:'status'})).head.phase,'queued')
  assert.equal(await h.dispatch(),'retry')
})
test('rollback of second source releases first and ciphertext substitution fails authentication',async t=>{
  const d=disk(t),f=d.f
  await f.subscribe()
  const q=submit(),other=submit()
  const parts=[{id:q.id,source:'first'},{id:other.id,source:'first'}]
  await assert.rejects(f.call(q,null,{binding,parts}),/duplicate_source/)
  parts[1].source='second'
  const db=new DatabaseSync(d.path)
  try{
    db.exec("CREATE TRIGGER stop_second BEFORE INSERT ON inputs WHEN (SELECT count(*) FROM inputs)=1 BEGIN SELECT RAISE(ABORT,'second'); END")
    await assert.rejects(f.call(q,null,{binding,parts}),/second/)
    assert.equal(db.prepare('SELECT count(*) n FROM inputs').get().n,0)
    db.exec('DROP TRIGGER stop_second')
    await f.call(q,null,{binding,parts})
    const third=submit()
    await f.call(third)
    db.prepare('UPDATE turns SET payload=(SELECT payload FROM turns WHERE id=?) WHERE id=?').run(third.id,q.id)
    await f.dispatch()
    assert.equal((await read(f,event(f))).error.message,'internal_error')
    assert.equal(f.recover()[0].phase,'awaiting_read')
  }finally{db.close()}
})
test('core retries receipt persistence without sending twice or forgetting early',async t=>{
  const {f}=disk(t),out=[]
  await f.subscribe()
  let attempts=0
  const engine=createEngine({binding,protocol:slackDM(out),call:f.call,includeBatch:true,options:{maxWaitMs:0},
    acknowledgeDelivery(proof){
      if(++attempts===1)return {id:randomUUID(),state:'confirmed'}
      return f.acknowledgeDelivery(proof)
    }})
  t.after(()=>engine.stop())
  assert.ok(engine.receive(message('origin','test')))
  await engine.tick()
  await f.dispatch()
  await read(f,event(f))
  await reply(f,event(f))
  engine.nextAt=0
  await engine.tick()
  const [row]=f.recover()
  assert.equal(row.phase,'awaiting_delivery')
  assert.equal(engine.retryConfirmation(row.id),true)
  assert.equal(await engine.stop(),true)
  assert.deepEqual(f.recover(),[])
  assert.equal(out.length,1)
  assert.equal(attempts,2)
})
test('a separate process cannot claim an in-flight head',async t=>{
  const gate=Promise.withResolvers()
  const {path,key,f}=disk(t,{clock:()=>1000,wire:(_,d)=>d.eventId?gate.promise:{status:200,challenge:d.challenge}})
  await f.subscribe()
  await f.call(submit())
  const parent=f.dispatch()
  const script=`
    import {fixture} from ${JSON.stringify(new URL('../fixtures/v8-demo.mjs',import.meta.url).href)}
    import {readFileSync} from 'node:fs'
    const {path,key}=JSON.parse(readFileSync(0,'utf8'))
    const child=fixture({path,key:Buffer.from(key,'hex'),clock:()=>1000})
    try{console.log(await child.dispatch(),child.frames.length)}
    finally{child.close()}
  `
  try{
    const output=execFileSync(process.execPath,['--input-type=module','-e',script],{
      timeout:10000,encoding:'utf8',input:JSON.stringify({path,key:key.toString('hex')})
    })
    assert.equal(output.trim(),'leased 0')
  }finally{gate.resolve({status:200});assert.equal(await parent,'delivered')}
})
test('pre-proof schema never invents confirmation or extends old deadlines',async t=>{
  let now=1000
  const d=disk(t,{clock:()=>now,settings:{eventTtlMs:1000}})
  await d.f.subscribe()
  const id=await complete(d.f)
  d.f.close()
  const db=new DatabaseSync(d.path)
  try{db.exec('DROP TABLE proofs')}finally{db.close()}
  const g=d.reopen()
  await assert.rejects(g.call(forget(id)),/unconfirmed/)
  assert.equal(g.recover()[0].reviewEnd,2000)
  now=2000
  assert.equal(g.recover()[0].state,'failed')
})
test('expired tombstone releases capacity and source for another request',async t=>{
  let now=1000
  const d=disk(t,{clock:()=>now,settings:{eventTtlMs:1000,capacity:1,retentionMs:86400000}})
  const f=d.f
  await f.subscribe()
  const send=q=>f.call(q,null,{binding,parts:[{id:q.id,source:'same'}]})
  await send(submit())
  await assert.rejects(send(submit()),/capacity/)
  now+=86401000
  const g=d.reopen()
  await g.subscribe()
  const q=submit()
  assert.equal((await g.call(q,null,{binding,parts:[{id:q.id,source:'same'}]})).state,'pending')
})
test('old callback denial after read and renewal cannot clear a reply',async t=>{
  const gate=Promise.withResolvers()
  const {f}=disk(t,{wire:(_,d)=>d.eventId?gate.promise:{status:200,challenge:d.challenge}})
  await f.subscribe()
  const q=submit()
  await f.call(q)
  const delayed=f.dispatch(),id=event(f)
  await read(f,id)
  await reply(f,id)
  await f.subscribe()
  gate.resolve({status:410})
  assert.equal(await delayed,'stale')
  assert.equal((await f.call(query(q.id))).answer,'answer')
})
test('unknown platform delivery leaves reply for manual review and never acknowledges',async t=>{
  const {f}=disk(t)
  await f.subscribe()
  let sent=0,confirmed=0
  const protocol={...slackDM([]),send(){sent++;throw Error('no_ack')}}
  const engine=createEngine({binding,protocol,call:f.call,includeBatch:true,options:{maxWaitMs:0},
    acknowledgeDelivery(){confirmed++}})
  t.after(()=>engine.stop())
  engine.receive(message('origin','hello'))
  await engine.tick()
  await f.dispatch()
  await read(f,event(f))
  await reply(f,event(f))
  engine.nextAt=0
  await assert.rejects(engine.tick(),/review_required/)
  assert.equal(await engine.stop(),false)
  const [id]=engine.stopReport.uncertainIds
  assert.deepEqual([sent,confirmed],[1,0])
  await assert.rejects(f.call(forget(id)),/unconfirmed/)
  assert.equal(f.server.inspectReply(f.issue(['review']),id).answer,'answer')
})

test('erased failed turn cannot consume the first receipt',async t=>{
  let now=1000
  const {f}=disk(t,{clock:()=>now,settings:{eventTtlMs:1000,reviewTtlMs:1000}})
  await f.subscribe()
  const old=await complete(f)
  now+=2000
  await f.call(forget(old))
  assert.deepEqual(await f.call(query(old)),{id:old,state:'failed'})
  assert.throws(()=>ack(f,old),/unavailable/)
  const next=await complete(f)
  ack(f,next)
  await f.call(forget(next))
  assert.deepEqual(await f.call(query(next)),{id:next,state:'failed',reason:'confirmed'})
  assert.equal(ack(f,next).state,'confirmed')
  assert.throws(()=>ack(f,next,'other'),/receipt_conflict/)
})
for(const revoke of [false,true])test('confirmed outcome survives payload clearing, revoke='+revoke,async t=>{
  let now=1000
  const d=disk(t,{clock:()=>now,settings:{eventTtlMs:1000,reviewTtlMs:1000}})
  const f=d.f
  await f.subscribe()
  const id=await complete(f)
  ack(f,id)
  if(revoke)await f.unsubscribe()
  else now+=2000
  const g=d.reopen()
  const [row]=g.recover()
  assert.equal(row.phase,'confirmed')
  assert.equal(row.confirmed,1000)
  assert.equal(row.payloadAvailable,false)
  assert.deepEqual(await g.call(query(id)),{id,state:'failed',reason:'confirmed'})
  assert.throws(()=>g.server.inspectReply(g.issue(['review']),id),/unavailable/)
  if(revoke){
    assert.throws(()=>ack(g,id),/not_active/)
    await g.subscribe()
  }
  assert.equal(ack(g,id).state,'confirmed')
})
test('receipt write failure rolls back and cannot authorize forget',async t=>{
  const {f,path}=disk(t)
  await f.subscribe()
  const id=await complete(f)
  const db=new DatabaseSync(path)
  try{
    db.exec("CREATE TRIGGER no_receipt AFTER UPDATE ON proofs BEGIN SELECT RAISE(ABORT,'injected'); END")
    assert.throws(()=>ack(f,id),/injected/)
    await assert.rejects(f.call(forget(id)),/unconfirmed/)
    assert.equal(f.recover()[0].confirmed,null)
    db.exec('DROP TRIGGER no_receipt')
    ack(f,id)
    assert.equal((await f.call(forget(id))).state,'erased')
  }finally{db.close()}
})
