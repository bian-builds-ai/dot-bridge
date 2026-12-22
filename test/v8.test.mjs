import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID,randomBytes,createHmac} from 'node:crypto'
import {mkdtempSync,readFileSync,readdirSync,unlinkSync,rmdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {fixture,defaults,secret} from '../fixtures/v8-demo.mjs'
import {createEngine} from '../index.mjs'
import {binding,slackDM,message} from '../fixtures/slack-dm.mjs'

const submit=(id=randomUUID(),text='hello')=>({op:'submit',id,text})
const query=id=>({op:'query',id})
const forget=id=>({op:'forget',id})
const meta=(id,source,tail=[])=>({binding,parts:[{id,source},...tail]})
const event=f=>JSON.parse(f.frames.at(-1).body).eventId
const read=(f,eventId)=>f.tool('read_event',{eventId})
const reply=(f,eventId,text='yes')=>f.tool('reply_event',{eventId,text})
function setup(t,options={}){
  const f=fixture(options)
  t.after(f.close)
  return f
}
function disk(t){
  const dir=mkdtempSync(join(tmpdir(),'bridge-v8-'))
  const path=join(dir,'queue.sqlite')
  const handles=[]
  t.after(()=>{
    for(const f of handles)f.close()
    for(const file of readdirSync(dir))unlinkSync(join(dir,file))
    rmdirSync(dir)
  })
  const key=randomBytes(32)
  return {path,key,open(options={}){
    const f=fixture({key,path,...options})
    handles.push(f)
    return f
  }}
}
function signature(frame,s){
  const h=frame.headers
  const bytes=h['webhook-id']+'.'+h['webhook-timestamp']+'.'+frame.body
  return 'v1,'+createHmac('sha256',Buffer.from(s.slice(6),'base64')).update(bytes).digest('base64')
}
test('V8 catalogs separate event, tool and bridge capabilities',async t=>{
  const f=setup(t)
  assert.deepEqual((await f.rpc('initialize')).result.capabilities,{events:{},tools:{}})
  assert.deepEqual((await f.rpc('tools/list')).result.tools.map(x=>x.name),['read_event','reply_event'])
  assert.deepEqual((await f.rpc('events/list')).result.events[0].delivery,['webhook'])
  assert.equal((await f.rpc('anything')).error.code,-32601)
  assert.equal((await f.rpc('events/list',{},f.host)).error.code,-32001)
  await assert.rejects(f.server.bridge(f.user).call(submit()),/denied/)
  await assert.rejects(f.server.dispatch(f.host),/denied/)
  await assert.rejects(f.call(submit()),/not_active/)
  await assert.rejects(f.call({op:'clear'}),/invalid_request/)
})
test('wrong principal, route, client, issuer, audience, expired or revoked grant denied',async t=>{
  const f=setup(t)
  for(const key of ['subject','route','client','issuer','audience','expiresAt']){
    const bad=f.issue(['subscribe'],{[key]:key==='expiresAt'?0:'other'})
    assert.equal((await f.rpc('events/subscribe',f.subscription(),bad)).error.code,-32001)
  }
  f.grants.delete(f.user)
  assert.equal((await f.subscribe()).error.code,-32001)
  assert.equal(f.frames.length,0)
})
test('strict offline endpoints, route and signing key checks before mock transport',async t=>{
  assert.throws(()=>fixture({settings:{callback:'http://localhost'}}),/invalid_request/)
  assert.throws(()=>fixture({settings:{extra:true}}),/invalid_request/)
  const f=setup(t)
  const p=f.subscription()
  for(const mod of [{url:'https://other.invalid/events'},{url:defaults.callback+'?x'},{secret:'whsec_YQ=='},{mode:'push'}]){
    assert.ok((await f.subscribe(undefined,{delivery:{...p.delivery,...mod}})).error)
  }
  assert.ok((await f.subscribe(undefined,{arguments:{route:'other'}})).error)
  assert.equal(f.frames.length,0)
})
for(const mode of ['mismatch','redirect','failure','replayed'])test('failed verification '+mode+' does not activate',async t=>{
  let previous
  const f=setup(t,{wire:(_,d)=>{
    if(mode==='failure')throw Error('wire detail')
    const old=previous
    previous=d.challenge
    return {status:200,redirected:mode==='redirect',challenge:mode==='mismatch'?'f'.repeat(64):mode==='replayed'?old:d.challenge}
  }})
  for(let i=0;i<2;i++){
    const r=await f.subscribe()
    assert.equal(r.error.code,-32015)
    assert.equal((await f.call({op:'status'})).state,'inactive')
  }
})
test('signed challenge, idempotent renewal, rotation and old signature cutoff',async t=>{
  let now=1000
  const f=setup(t,{clock:()=>now}),a=secret(),b=secret()
  const first=(await f.subscribe(a)).result
  assert.equal(f.frames[0].headers['webhook-signature'],signature(f.frames[0],a))
  assert.equal(f.frames[0].headers['X-MCP-Subscription-Id'],first.id)
  now+=20
  const second=(await f.subscribe(b)).result
  assert.equal(first.id,second.id)
  assert.ok(second.refreshBefore>first.refreshBefore)
  for(const keys of [[b,a],[b]]){
    await f.call(submit())
    await f.dispatch()
    const frame=f.frames.at(-1)
    assert.equal(frame.headers['webhook-signature'],keys.map(s=>signature(frame,s)).join(' '))
    assert.equal(frame.headers['webhook-id'],event(f))
    assert.deepEqual(JSON.parse(frame.body).data,{eventId:event(f)})
    assert.ok(!frame.body.includes('hello'))
    await read(f,event(f))
    await reply(f,event(f))
    now+=30001
  }
})
test('in-flight subscription cannot override unsubscribe or a new grant decision',async t=>{
  const gate=Promise.withResolvers()
  const f=setup(t,{wire:async(_,d)=>{await gate.promise;return {status:200,challenge:d.challenge}}})
  const pending=f.subscribe()
  await f.unsubscribe()
  gate.resolve()
  assert.equal((await pending).error.message,'stale')
  assert.equal((await f.call({op:'status'})).state,'inactive')
})
test('subscription expiry survives rejection, rollback of clock and resubscription',async t=>{
  let now=1000
  const f=setup(t,{clock:()=>now}),q=submit()
  await f.subscribe(undefined,{ttlMs:500})
  await f.call(q)
  await f.dispatch()
  const id=event(f)
  now+=501
  assert.ok((await read(f,id)).error)
  now=1000
  await f.subscribe()
  assert.equal((await f.call(query(q.id))).state,'failed')
  assert.ok((await read(f,id)).error)
})
test('explicit revocation invalidates opened tools and outstanding events',async t=>{
  const f=setup(t),q=submit()
  await f.subscribe()
  await f.call(q)
  await f.dispatch()
  const id=event(f)
  await read(f,id)
  await f.unsubscribe()
  await f.unsubscribe()
  await f.subscribe()
  assert.ok((await reply(f,id)).error)
  assert.equal(await f.dispatch(),'idle')
  assert.equal((await f.call(query(q.id))).state,'failed')
})
test('read-before-reply, scoped tools, filtered text and single winner',async t=>{
  const f=setup(t),g=setup(t,{settings:{owner:'second'}}),q=submit()
  await f.subscribe()
  await g.subscribe()
  await f.call(q)
  await f.dispatch()
  const id=event(f)
  assert.ok((await read(g,id)).error)
  assert.ok((await reply(f,id)).error)
  assert.ok((await f.tool('read_event',{eventId:id,peer:'wrong'})).error)
  assert.ok((await read(f,id)).result)
  assert.ok((await reply(f,id,'password')).error)
  assert.ok((await f.tool('reply_event',{eventId:id,text:'x'},f.issue(['read']))).error)
  const replies=await Promise.all([reply(f,id),reply(f,id,'two')])
  assert.equal(replies.filter(r=>r.result).length,1)
  const saved=await f.call(query(q.id))
  assert.ok((await reply(f,id)).result)
  assert.deepEqual(await f.call(query(q.id)),saved)
  assert.equal((await f.call(query(q.id))).answer,'yes')
  assert.ok((await read(f,id)).error)
})
test('overlapping batches roll back entirely, tombstones survive forget',async t=>{
  const f=setup(t),a=submit(),b=submit()
  await f.subscribe()
  await f.call(a,null,meta(a.id,'first'))
  await f.call(a,null,meta(a.id,'first'))
  await assert.rejects(f.call({...a,text:'different'},null,meta(a.id,'first')),/id_conflict/)
  await assert.rejects(f.call(b,null,meta(b.id,'new',[{id:randomUUID(),source:'first'}])),/duplicate_source/)
  assert.equal((await f.call(query(b.id))).state,'absent')
  await assert.rejects(f.call(forget(a.id)),/pending/)
  await f.dispatch()
  await read(f,event(f))
  await reply(f,event(f))
  await assert.rejects(f.call(forget(a.id)),/unconfirmed/)
  f.acknowledgeDelivery({id:a.id,binding,receipt:'mock-ack'})
  await f.call(forget(a.id))
  assert.equal((await f.call(forget(a.id))).state,'erased')
  assert.equal((await f.call(a,null,meta(a.id,'first'))).state,'failed')
  await assert.rejects(f.call(b,null,meta(b.id,'first')),/duplicate_source/)
  await f.call(b,null,meta(b.id,'new'))
})
test('capacity refuses eviction until retention ends and TTL retires without delivery',async t=>{
  let now=1000
  const f=setup(t,{clock:()=>now,settings:{capacity:1,eventTtlMs:1000,retentionMs:86400000}})
  const q=submit()
  await f.subscribe()
  await f.call(q)
  now+=1000
  assert.equal((await f.call(query(q.id))).state,'failed')
  await assert.rejects(f.call(submit()),/capacity/)
  assert.equal(await f.dispatch(),'idle')
  now+=86400000
  const observer=f.issue(['bridge'])
  assert.equal((await f.server.bridge(observer).call(query(q.id))).state,'absent')
})
test('real engine passes route, original expiry and durable input mapping',async t=>{
  const d=disk(t),f=d.open(),out=[]
  await f.subscribe()
  const engine=createEngine({binding,protocol:slackDM(out),call:f.call,includeBatch:true,acknowledgeDelivery:f.acknowledgeDelivery,options:{maxWaitMs:0}})
  t.after(()=>engine.stop())
  engine.receive(message('one','A'))
  engine.receive(message('two','B'))
  await engine.tick()
  const [batch]=f.recover()
  assert.equal(batch.inputIds.length,2)
  assert.equal(await engine.stop(),false)
  assert.deepEqual(engine.stopReport.pendingBatches[0].inputIds,batch.inputIds)
  f.close()
  const g=d.open()
  assert.deepEqual(g.recover(),[batch])
  const q=submit()
  await assert.rejects(g.call(q,null,meta(q.id,'two')),/duplicate_source/)
  await assert.rejects(g.call(q,null,{...meta(q.id,'other'),binding:{...binding,peer:'else'}}),/wrong_route/)
  await assert.rejects(g.call(q,null,{...meta(q.id,'other'),expiresAt:1}),/expired/)
  assert.deepEqual(out,[])
})
test('restart after abrupt worker exit keeps claimed event and fences retries',async t=>{
  const d=disk(t)
  // Synthetic in-memory test values go through stdin only. No production credentials.
  const script=`
    import {fixture} from ${JSON.stringify(new URL('../fixtures/v8-demo.mjs',import.meta.url).href)}
    import {readFileSync} from 'node:fs'
    const {key,path}=JSON.parse(readFileSync(0,'utf8'))
    const f=fixture({key:Buffer.from(key,'hex'),path,clock:()=>1000,wire:(_,data)=>{
      if(data.eventId)process.exit(77)
      return {status:200,challenge:data.challenge}
    }})
    await f.subscribe()
    await f.call({op:'submit',id:crypto.randomUUID(),text:'from child'})
    await f.dispatch()
  `
  assert.throws(()=>execFileSync(process.execPath,['--input-type=module','-e',script],{
    timeout:10000,input:JSON.stringify({key:d.key.toString('hex'),path:d.path})
  }),e=>e.status===77)
  let now=1001
  const f=d.open({clock:()=>now})
  assert.equal(await f.dispatch(),'leased')
  now+=5000
  assert.equal(await f.dispatch(),'delivered')
  const id=event(f)
  await read(f,id)
  f.close()
  const g=d.open({clock:()=>now})
  assert.equal(await g.dispatch(),'awaiting_reply')
  assert.ok((await reply(g,g.server.resumePending(g.issue(['resume'])).eventId)).result)
  g.close()
  const h=d.open({clock:()=>now})
  const [row]=h.recover()
  assert.equal((await h.call(query(row.id))).answer,'yes')
  assert.equal(await h.dispatch(),'idle')
  h.acknowledgeDelivery({binding,id:row.id,receipt:'reconciled-ack'})
  await h.call(forget(row.id))
  assert.deepEqual(h.recover(),[])
})
test('two connections, stale lease response cannot revoke newer delivery',async t=>{
  const d=disk(t),gate=Promise.withResolvers()
  let now=1000
  const f=d.open({clock:()=>now,wire:(_,data)=>data.eventId?gate.promise:{status:200,challenge:data.challenge}})
  const g=d.open({clock:()=>now})
  await f.subscribe()
  await f.call(submit())
  const slow=f.dispatch()
  assert.equal(await g.dispatch(),'leased')
  now+=5001
  assert.equal(await g.dispatch(),'delivered')
  assert.equal(event(f),event(g))
  gate.resolve({status:410})
  assert.equal(await slow,'stale')
  assert.ok((await read(g,event(g))).result)
})
test('FIFO head only advances on reply, later items remain isolated',async t=>{
  const f=setup(t)
  await f.subscribe()
  for(const text of ['first','second'])await f.call(submit(randomUUID(),text))
  for(const text of ['first','second']){
    assert.equal(await f.dispatch(),'delivered')
    const id=event(f)
    assert.equal(await f.dispatch(),'awaiting_read')
    assert.equal(JSON.parse((await read(f,id)).result.content[0].text).text,text)
    await reply(f,id)
  }
})
test('bounded retry preserves event identity, signs again and expires attempts',async t=>{
  let now=1000
  const f=setup(t,{clock:()=>now,wire:(_,data)=>data.eventId?{status:503}:{status:200,challenge:data.challenge}})
  const q=submit()
  await f.subscribe()
  await f.call(q)
  for(const delay of [1000,2000,4000]){
    assert.equal(await f.dispatch(),'retry')
    assert.equal(await f.dispatch(),'backoff')
    now+=delay
  }
  assert.equal(await f.dispatch(),'failed')
  const frames=f.frames.slice(1)
  assert.equal(new Set(frames.map(frame=>frame.body)).size,1)
  assert.equal(new Set(frames.map(frame=>frame.headers['webhook-signature'])).size,4)
  assert.equal((await f.call(query(q.id))).state,'failed')
  assert.equal(await f.dispatch(),'idle')
})
for(const status of [410,413])test('permanent callback response '+status+' stops retries',async t=>{
  const f=setup(t,{wire:(_,data)=>data.eventId?{status}:{status:200,challenge:data.challenge}})
  const q=submit()
  await f.subscribe()
  await f.call(q)
  assert.equal(await f.dispatch(),status===410?'revoked':'failed')
  assert.equal((await f.call(query(q.id))).state,'failed')
  if(status===410)await assert.rejects(f.dispatch(),/not_active/)
  else assert.equal(await f.dispatch(),'idle')
})
test('wrong key and route fail closed, file has no raw text, secret or source',async t=>{
  const d=disk(t),f=d.open(),s=secret(),q=submit(randomUUID(),'confidential input fixture')
  await f.subscribe(s)
  await f.call(q,null,meta(q.id,'private-origin-marker'))
  await f.dispatch()
  await read(f,event(f))
  await reply(f,event(f),'confidential reply fixture')
  f.close()
  const bytes=readFileSync(d.path)
  for(const value of [q.text,s,'private-origin-marker','confidential reply fixture',defaults.owner,defaults.callback]){
    assert.equal(bytes.includes(Buffer.from(value)),false)
  }
  assert.throws(()=>d.open({key:randomBytes(32)}),/wrong_store/)
  assert.throws(()=>d.open({settings:{peer:'wrong'}}),/wrong_store/)
  const db=new DatabaseSync(d.path)
  try{db.exec('UPDATE turns SET payload=zeroblob(length(payload))')}finally{db.close()}
  await assert.rejects(d.open().call(query(q.id)))
})
test('real SQLite write abort rolls back all turns and source marks',async t=>{
  const d=disk(t),f=d.open(),q=submit()
  await f.subscribe()
  const db=new DatabaseSync(d.path)
  try{
    db.exec("CREATE TRIGGER injected BEFORE INSERT ON inputs BEGIN SELECT RAISE(ABORT,'injected'); END")
    await assert.rejects(f.call(q),/injected/)
    assert.deepEqual(f.recover(),[])
    db.exec('DROP TRIGGER injected')
    assert.equal((await f.call(q)).state,'pending')
  }finally{db.close()}
})
test('V8 engine wiring requires batch metadata',t=>{
  const f=setup(t)
  assert.throws(()=>createEngine({binding,protocol:slackDM([]),call:f.call}),/batch_required/)
})
test('late error from pre-renewal dispatch cannot revoke renewed subscription',async t=>{
  const gate=Promise.withResolvers()
  const f=setup(t,{wire:(_,d)=>d.eventId?gate.promise:{status:200,challenge:d.challenge}})
  await f.subscribe()
  await f.call(submit())
  const delayed=f.dispatch()
  await f.subscribe()
  gate.resolve({status:410})
  assert.equal(await delayed,'failed')
  assert.equal((await f.call({op:'status'})).state,'ready')
})
test('challenge timeout aborts hung receiver without activation',{timeout:2000},async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  let signal
  const f=setup(t,{wire:frame=>{signal=frame.signal;return new Promise(()=>{})}})
  const pending=f.subscribe()
  t.mock.timers.tick(3000)
  assert.equal((await pending).error.code,-32015)
  assert.equal(signal.aborted,true)
  assert.equal((await f.call({op:'status'})).state,'inactive')
})
test('revoked grant during handshake prevents activation',async t=>{
  const gate=Promise.withResolvers()
  const f=setup(t,{wire:async(_,d)=>{await gate.promise;return {status:200,challenge:d.challenge}}})
  const pending=f.subscribe()
  f.grants.delete(f.user)
  gate.resolve()
  assert.equal((await pending).error.code,-32001)
  assert.equal((await f.call({op:'status'})).state,'inactive')
})
