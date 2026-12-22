import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Journal} from '../src/journal.mjs'
import {setTimeout as wait} from 'node:timers/promises'
import {createEngine,createLocalConnector} from '../index.mjs'

const binding={adapter:'fixture',account:'app',peer:'contact'}
const complete=id=>({id,state:'complete',answer:'ok',sent:10,opened:11,replied:12,ack:200})
const fail=()=>{throw Error('observer')}
function setup(t,{notify,confirmed,call,send,ttl,requestTimeoutMs}={}){
  const attempts=[],ops=[]
  const protocol={name:binding.adapter,confirmed,
    decode:([source,text])=>({...binding,source,text,direction:'inbound',kind:'friend',
      expiresAt:ttl?Date.now()+ttl:undefined}),
    send(row){attempts.push(row.id);return send?send(row):'ack'}}
  const engine=createEngine({binding,protocol,notify,requestTimeoutMs,options:{maxWaitMs:0},
    call(req,signal){
      ops.push(req.op)
      return call?call(req,signal):req.op==='forget'?{id:req.id,state:'erased'}:complete(req.id)
    }})
  t.after(()=>engine.stop())
  return {engine,attempts,ops,add:(id='1',text='hi')=>engine.receive([id,text])}
}

test('observer failures never change acceptance or double-count a delivery',async t=>{
  const {engine,attempts,ops,add}=setup(t,{notify:fail})
  assert.equal(add(),true)
  await engine.tick()
  await engine.tick()
  assert.deepEqual([engine.accepted,engine.done,engine.sent,attempts.length],[1,1,1,1])
  assert.deepEqual(ops,['submit','forget'])
  assert.equal(engine.b.inbox().length,0)
  assert.equal(await engine.stop(),true)
  assert.equal(engine.stopReport.notificationErrors,2)
})
test('retry observer cannot replace transport state',async t=>{
  const {engine,add}=setup(t,{notify:fail,call(){throw Error('transient')}})
  add()
  await engine.tick()
  assert.equal(engine.retries,1)
  assert.equal(engine.closed,false)
  assert.equal(await engine.stop(),false)
})
test('confirmation hook is retried explicitly without repeating transport or counters',async t=>{
  const ids=[]
  const {engine,add,attempts,ops}=setup(t,{confirmed(id){ids.push(id);if(ids.length===1)fail()}})
  add()
  await engine.tick()
  await engine.tick()
  assert.equal(add('2'),false)
  assert.equal(engine.retryConfirmation('wrong'),false)
  assert.equal(engine.retryConfirmation(ids[0]),true)
  assert.equal(engine.retryConfirmation(ids[0]),false)
  assert.equal(await engine.stop(),true)
  assert.deepEqual(ids,[attempts[0],attempts[0]])
  assert.deepEqual([attempts.length,engine.done,engine.sent],[1,1,1])
  assert.deepEqual(ops,['submit','forget'])
})
test('failed confirmation survives shutdown as a review item',async t=>{
  const {engine,add,attempts}=setup(t,{confirmed:fail})
  add()
  await engine.tick()
  assert.equal(await engine.stop(),false)
  assert.deepEqual(engine.stopReport.confirmationIds,attempts)
  assert.equal(engine.stopReport.uncertainDeliveries,0)
})
test('sequential and concurrent shutdown share one stable promise',async t=>{
  const {engine}=setup(t)
  const stop=engine.stop()
  assert.equal(engine.stop(),stop)
  assert.equal(await stop,true)
  assert.equal(engine.stop(),stop)
  assert.ok(Object.isFrozen(engine.stopReport))
})
test('queued but unsent messages are reported separately',async t=>{
  const {engine,add}=setup(t)
  add()
  assert.equal(await engine.stop(),false)
  assert.equal(engine.stopReport.unfinishedInputs,1)
  assert.equal(engine.stopReport.uncertainDeliveries,0)
  const {unfinishedIds,unsentIds,pendingIds,pendingBatches}=engine.stopReport
  assert.equal(unfinishedIds.length,1)
  assert.deepEqual(unsentIds,unfinishedIds)
  assert.deepEqual([pendingIds,pendingBatches],[[],[]])
})
test('lost platform receipt remains unresolved even when the connector completed',async t=>{
  const {engine,add,ops,attempts}=setup(t,{send:fail})
  add()
  await assert.rejects(engine.tick(),/review_required/)
  assert.equal(await engine.stop(),false)
  assert.equal(engine.stopReport.uncertainDeliveries,1)
  assert.equal(engine.stopReport.requiresReview,true)
  assert.equal(attempts.length,1)
  assert.ok(!ops.includes('forget'))
})
test('local connector timestamps never regress and an expired turn stays retired',async()=>{
  let now=1000
  const {call,responder,close}=createLocalConnector({clock:()=>now,ttlMs:5000})
  const id=randomUUID()
  await call({op:'submit',id,text:'hey'})
  const {eventId}=responder.event()
  now=2000
  responder.read(eventId)
  now=500
  responder.reply(eventId,'ok')
  const r=await call({op:'query',id})
  assert.ok(r.sent<=r.opened&&r.opened<=r.replied)
  now=6000
  assert.equal((await call({op:'query',id})).state,'failed')
  now=1
  assert.equal((await call({op:'query',id})).state,'failed')
  close()
})
test('invalid clocks fail before storing a turn',async()=>{
  for(const n of [NaN,Infinity,-1,Number.MAX_SAFE_INTEGER]){
    const c=createLocalConnector({clock:()=>n})
    await assert.rejects(c.call({op:'submit',id:randomUUID(),text:'hi'}),/invalid_clock/)
    c.close()
  }
})
test('2048 recent source IDs reject even changed text, evicted IDs can re-enter',async t=>{
  const {engine,add}=setup(t)
  for(let i=1;i<=2048;i++){
    assert.ok(add(String(i)))
    if(i%5===0||i===2048)await engine.tick()
  }
  assert.equal(add('1','changed'),false)
  assert.ok(add('2049'))
  await engine.tick()
  assert.equal(add('2','changed'),false)
  assert.equal(add('1','changed'),true)
  assert.equal(engine.seen.size,2048)
})
test('pending past the original expiry cannot query again during backoff',async t=>{
  const {engine,add,ops}=setup(t,{ttl:60,call:({id})=>({id,state:'pending'})})
  add()
  await engine.tick()
  await wait(80)
  await assert.rejects(engine.tick(),/expired/)
  assert.deepEqual(ops,['submit'])
  assert.equal(await engine.stop(),false)
})
for(const wrong of [undefined,'another-id'])test('forget requires the exact request ID '+String(wrong),async t=>{
  const {engine,add}=setup(t,{call:({op,id})=>op==='forget'?{id:wrong,state:'erased'}:complete(id)})
  add()
  await engine.tick()
  assert.equal(await engine.stop(),false)
  assert.equal(engine.stopReport.pendingRequests,1)
  assert.equal(engine.stopReport.cleanupDue,1)
})

test('late submit after timeout cannot trigger delivery',async t=>{
  let finish,signal
  const {engine,add,attempts}=setup(t,{requestTimeoutMs:50,call({id},s){
    signal=s
    return new Promise(resolve=>{finish=()=>resolve(complete(id))})
  }})
  add()
  await assert.rejects(engine.tick(),/request_timeout/)
  assert.equal(signal.aborted,true)
  finish()
  await engine.tick()
  assert.equal(await engine.stop(),false)
  assert.deepEqual(attempts,[])
})
test('stop cancels a hung call even when the driver ignores its signal',{timeout:2000},async t=>{
  const started=Promise.withResolvers()
  const {engine,add,ops}=setup(t,{call(req,signal){
    started.resolve(signal)
    return new Promise(()=>{})
  }})
  add()
  const tick=engine.tick()
  const signal=await started.promise
  assert.equal(await engine.stop(),false)
  await tick
  assert.ok(signal.aborted)
  assert.deepEqual(ops,['submit'])
  assert.equal(engine.stopReport.pendingRequests,1)
})
test('transaction rollback has no hook, count or erasure side effect',async t=>{
  let hooks=0
  const {engine,add,attempts,ops}=setup(t,{confirmed(){hooks++}})
  engine.b.db.exec("CREATE TRIGGER rollback_test BEFORE DELETE ON jobs BEGIN SELECT RAISE(ABORT,'rollback_test'); END")
  add()
  await assert.rejects(engine.tick(),/rollback_test/)
  assert.equal(engine.b.inbox().length,1)
  assert.equal(engine.deadlines.size,1)
  await engine.tick()
  assert.deepEqual([attempts.length,hooks,engine.done,engine.sent],[1,0,0,0])
  assert.deepEqual(ops,['submit'])
  assert.equal(await engine.stop(),false)
  assert.ok(engine.stopReport.finalizeFailed)
})
test('async hooks cannot produce unhandled rejections or silently confirm',async t=>{
  const {engine,add,attempts}=setup(t,{notify:async()=>fail(),confirmed:async()=>fail()})
  add()
  await engine.tick()
  assert.equal(engine.retryConfirmation(attempts[0]),false)
  assert.equal(await engine.stop(),false)
  assert.equal(engine.stopReport.notificationErrors,2)
  assert.deepEqual(engine.stopReport.confirmationIds,attempts)
})
test('transient cleanup retry targets only the delivered UUID',async t=>{
  const ids=[]
  const {engine,add,attempts}=setup(t,{call({op,id}){
    if(op==='submit')return complete(id)
    ids.push(id)
    if(ids.length===1)throw Error('busy')
    return {id,state:'erased'}
  }})
  add()
  await engine.tick()
  await Promise.allSettled(engine.cleaning)
  engine.cleanupDue.set(attempts[0],0)
  engine.maintain()
  engine.maintain()
  assert.equal(await engine.stop(),true)
  assert.deepEqual(ids,[attempts[0],attempts[0]])
  assert.equal(attempts.length,1)
})
test('journal retains its marker after foreign forget receipts across restart',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'journal-'))
  const id=randomUUID()
  const j=new Journal(dir,async()=>({id:randomUUID(),state:'erased'}))
  j.record(id)
  try{
    await assert.rejects(j.send({op:'forget',id}),/unmatched/)
    const fresh=new Journal(dir,async req=>({id:req.id,state:req.op==='query'?'complete':'erased'}))
    assert.ok(fresh.known.has(id))
    assert.equal(await fresh.reconcile(),0)
  }finally{
    new Journal(dir,null).remove(id)
    rmdirSync(dir)
  }
})
test('invalid timeout settings are rejected before opening the queue',()=>{
  for(const requestTimeoutMs of [0,-1,1.2,240001,NaN]){
    assert.throws(()=>createEngine({requestTimeoutMs}),/invalid_timeout/)
  }
})
test('async decode and validation fail closed without sending',async t=>{
  const {engine,add,attempts}=setup(t)
  const decode=engine.protocol.decode
  engine.protocol.decode=async()=>fail()
  assert.equal(add(),false)
  engine.protocol.decode=decode
  engine.protocol.validateReply=async()=>fail()
  assert.ok(add())
  await assert.rejects(engine.tick(),/async_hook/)
  assert.deepEqual(attempts,[])
  assert.equal(await engine.stop(),false)
})
test('stop during platform send waits for its receipt and cleans up once',async t=>{
  const started=Promise.withResolvers(),receipt=Promise.withResolvers()
  const {engine,add,attempts,ops}=setup(t,{send(){
    started.resolve()
    return receipt.promise
  }})
  add()
  const tick=engine.tick()
  await started.promise
  const stopping=engine.stop()
  assert.equal(engine.stop(),stopping)
  assert.equal(add('2'),false)
  receipt.resolve('ack')
  await tick
  assert.equal(await stopping,true)
  assert.deepEqual(ops,['submit','forget'])
  assert.equal(attempts.length,1)
})
test('foreign query response cannot authorize resubmission',async t=>{
  const {engine,add,attempts,ops}=setup(t,{call:({id,op})=>
    op==='submit'?{id,state:'pending'}:{id:randomUUID(),state:'absent'}})
  add()
  await engine.tick()
  engine.nextAt=0
  await assert.rejects(engine.tick(),/unmatched/)
  assert.equal(await engine.stop(),false)
  assert.deepEqual(ops,['submit','query'])
  assert.equal(attempts.length,0)
})

const inputIds=engine=>engine.b.db.prepare('SELECT id FROM jobs ORDER BY seq').all().map(r=>r.id)
test('stop partitions merged pending inputs and queued tail without exposing content',async t=>{
  const {engine,add}=setup(t,{call:({id})=>({id,state:'pending'})})
  add('sample-source','sample-body')
  add('second')
  await engine.tick()
  add('tail')
  const ids=inputIds(engine)
  assert.equal(ids.length,3)
  assert.equal(await engine.stop(),false)
  const r=engine.stopReport
  assert.deepEqual(r.unfinishedIds,ids)
  assert.deepEqual(r.unsentIds,[ids[2]])
  assert.deepEqual(r.pendingIds,[ids[0]])
  assert.deepEqual(r.pendingBatches,[{requestId:ids[0],inputIds:ids.slice(0,2)}])
  for(const item of [r.unfinishedIds,r.unsentIds,r.pendingIds,r.pendingBatches,
    r.pendingBatches[0],r.pendingBatches[0].inputIds])assert.ok(Object.isFrozen(item))
  assert.doesNotMatch(JSON.stringify(r),/sample-source|sample-body|second|tail/)
})
test('confirmed batch retains its original IDs until hook and cleanup succeed',async t=>{
  const {engine,add}=setup(t,{confirmed:fail})
  add('one')
  add('two')
  const ids=inputIds(engine)
  await engine.tick()
  assert.deepEqual(inputIds(engine),[])
  assert.equal(await engine.stop(),false)
  const r=engine.stopReport
  assert.deepEqual(r.unfinishedIds,[])
  assert.deepEqual(r.unsentIds,[])
  assert.deepEqual(r.confirmationIds,[ids[0]])
  assert.deepEqual(r.pendingBatches,[{requestId:ids[0],inputIds:ids}])
})
test('late observer rejection affects live counters only',async t=>{
  const gate=Promise.withResolvers()
  const {engine,add}=setup(t,{notify:()=>gate.promise})
  add()
  await engine.tick()
  assert.equal(await engine.stop(),true)
  const r=engine.stopReport
  gate.reject(Error('late'))
  await wait(0)
  assert.deepEqual([r.pendingNotifications,r.notificationErrors],[2,0])
  assert.deepEqual([engine.pendingNotifications,engine.notificationErrors],[0,2])
  assert.deepEqual(r.pendingBatches,[])
})
test('hung observer never holds shutdown open',{timeout:1500},async t=>{
  const {engine,add}=setup(t,{notify:()=>new Promise(()=>{})})
  add()
  await engine.tick()
  assert.equal(await engine.stop(),true)
  assert.equal(engine.stopReport.pendingNotifications,2)
  assert.equal(engine.stopReport.requiresReview,false)
})
test('45s platform timeout is uncertain and a late receipt cannot replay',{timeout:3000},async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const receipt=Promise.withResolvers(),started=Promise.withResolvers()
  const {engine,add,ops,attempts}=setup(t,{send(){
    started.resolve()
    return receipt.promise
  }})
  add()
  const tick=engine.tick()
  await started.promise
  t.mock.timers.tick(44999)
  await wait(0)
  assert.equal(engine.running,true)
  t.mock.timers.tick(1)
  await assert.rejects(tick,/review_required/)
  receipt.resolve('late')
  await engine.tick()
  assert.equal(await engine.stop(),false)
  assert.equal(attempts.length,1)
  assert.deepEqual(ops,['submit'])
  assert.deepEqual(engine.stopReport.uncertainIds,attempts)
  assert.deepEqual(engine.stopReport.unfinishedIds,attempts)
  assert.deepEqual(engine.stopReport.unsentIds,[])
  assert.equal(engine.sent,0)
})
test('same-ID resubmit after absent keeps one ordered batch and settled observers',async t=>{
  const requests=[]
  const {engine,add,ops}=setup(t,{notify:async()=>{},call({op,id}){
    requests.push(id)
    if(requests.length===1)throw Error('transient')
    return {id,state:op==='query'?'absent':'pending'}
  }})
  add('a')
  add('b')
  const ids=inputIds(engine)
  await engine.tick()
  engine.nextAt=0
  await engine.tick()
  assert.equal(await engine.stop(),false)
  assert.deepEqual(ops,['submit','query','submit'])
  assert.deepEqual(requests,[ids[0],ids[0],ids[0]])
  assert.deepEqual(engine.stopReport.pendingBatches,[{requestId:ids[0],inputIds:ids}])
  assert.deepEqual(engine.stopReport.unsentIds,[])
  assert.equal(engine.stopReport.pendingNotifications,0)
  assert.equal(engine.stopReport.notificationErrors,0)
})
for(const success of [true,false])test('concurrent stop waits for cleanup retry, success='+success,async t=>{
  const retry=Promise.withResolvers(),started=Promise.withResolvers()
  let count=0
  const {engine,add,attempts,ops}=setup(t,{call({op,id}){
    if(op==='submit')return complete(id)
    if(++count===1)throw Error('transient')
    started.resolve(id)
    return retry.promise
  }})
  add('first')
  add('last')
  const ids=inputIds(engine)
  await engine.tick()
  await Promise.allSettled(engine.cleaning)
  engine.cleanupDue.set(ids[0],0)
  engine.maintain()
  assert.equal(await started.promise,ids[0])
  const stopping=engine.stop()
  engine.maintain()
  assert.equal(engine.stop(),stopping)
  await wait(0)
  assert.equal(engine.stopReport,undefined)
  retry.resolve({id:success?ids[0]:randomUUID(),state:'erased'})
  assert.equal(await stopping,success)
  assert.deepEqual(ops,['submit','forget','forget'])
  assert.equal(attempts.length,1)
  assert.deepEqual(engine.stopReport.pendingBatches,success?[]:[{requestId:ids[0],inputIds:ids}])
  assert.equal(engine.stopReport.cleanupDue,success?0:1)
})
