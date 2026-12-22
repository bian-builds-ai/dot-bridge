import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID,randomBytes} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {fixture} from '../fixtures/v8-demo.mjs'
import {agentHost} from '../src/v8/agent.mjs'

const settings={eventTtlMs:1000,reviewTtlMs:2000}
const issue=f=>f.issue(['agent','dispatch','bridge'])
const agent=(f,...args)=>f.server.agent(issue(f),...args)
const outcome=(f,id)=>agent(f,'outcome',id).state
const submit=id=>({op:'submit',id,text:'original'})
async function answered(f){
  const id=randomUUID()
  assert.equal((await f.call(submit(id))).state,'pending')
  assert.equal(await f.dispatch(),'delivered')
  const {eventId}=JSON.parse(f.frames.at(-1).body)
  await f.tool('read_event',{eventId})
  assert.equal((await f.tool('reply_event',{eventId,text:'answer'})).result.content.length,1)
  return id
}
function disk(t){
  const dir=mkdtempSync(join(tmpdir(),'review-d31-'))
  const path=join(dir,'v8.sqlite'),key=randomBytes(32)
  let now=10000
  const handles=[]
  t.after(()=>{
    for(const f of handles)f.close()
    rmSync(dir,{recursive:true,force:true,maxRetries:3})
  })
  function open(){
    const f=fixture({path,key,settings,clock:()=>now})
    handles.push(f)
    return f
  }
  return {open,path,at:offset=>{now=10000+offset}}
}

for(const cause of ['review expiry','subscription expiry','unsubscribe']){
  test(cause+' closes unknown handoff across restart; no resend, false receipt or week-long lock',async t=>{
    const db=disk(t)
    const f=db.open()
    await f.subscribe(undefined,{ttlMs:cause==='subscription expiry'?1500:60000})
    const id=await answered(f)
    assert.equal(agent(f,'take').id,id)
    assert.equal(outcome(f,id),'review')
    const end=cause==='subscription expiry'?1500:3000
    db.at(end-1)
    assert.equal(agent(f,'status').state,'review')
    if(cause==='unsubscribe')await f.unsubscribe()
    else db.at(end)
    // The maintenance transaction must survive even a rejected late confirmation.
    assert.throws(()=>agent(f,'confirm',id,'late'),/unavailable|not_active/)
    assert.equal(outcome(f,id),'unconfirmed_closed')
    assert.equal(agent(f,'status').state,cause==='review expiry'?'ready':'inactive')
    f.close()
    const raw=new DatabaseSync(db.path,{readOnly:true})
    try{
      const r=raw.prepare('SELECT payload,receipt,confirmed FROM turns JOIN proofs USING(id) JOIN handoffs USING(id) WHERE id=?').get(id)
      assert.deepEqual([r.payload,r.receipt,r.confirmed],[null,null,null])
    }finally{raw.close()}
    db.at(10)
    const g=db.open()
    await g.subscribe()
    assert.equal(g.recover()[0].phase,'unconfirmed_closed')
    assert.equal(agent(g,'take').state,'empty')
    assert.equal((await g.call(submit(id))).state,'failed')
    const next=randomUUID()
    await assert.rejects(g.call(submit(next),undefined,{binding:g.config,parts:[{id:next,source:id}]}),/duplicate_source/)
    assert.throws(()=>agent(g,'confirm',id,'late'),/unavailable/)
    const fresh=await answered(g)
    assert.equal(agent(g,'take').id,fresh)
    assert.equal(agent(g,'confirm',fresh,'ok').state,'confirmed')
    assert.equal(outcome(g,id),'unconfirmed_closed')
    db.at(settings.eventTtlMs+g.config.retentionMs-1)
    assert.equal(outcome(g,id),'unconfirmed_closed')
    db.at(settings.eventTtlMs+g.config.retentionMs)
    assert.equal(outcome(g,id),'absent')
  })
}
test('two SQLite connections share a single claim; receipt just before deadline wins',async t=>{
  const db=disk(t),a=db.open(),b=db.open()
  await a.subscribe()
  const id=await answered(a)
  const attempts=await Promise.all([a,b].map(f=>Promise.resolve().then(()=>agent(f,'take'))))
  assert.deepEqual(attempts.map(x=>x.state),['complete','review'])
  assert.equal(attempts[1].answer,undefined)
  db.at(2999)
  assert.equal(agent(b,'confirm',id,'verified').state,'confirmed')
  db.at(3000)
  assert.equal(outcome(a,id),'confirmed')
  assert.equal(agent(a,'confirm',id,'verified').state,'confirmed')
  assert.throws(()=>agent(a,'confirm',id,'conflicting'),/receipt_conflict/)
})
test('review deadline wakes a blocked follower with no caller polling',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  let now=10000
  const f=fixture({clock:()=>now,settings})
  const signals=[]
  const host=agentHost({server:f.server,grant:issue(f),config:f.config,notify:m=>signals.push(m.state)})
  t.after(async()=>{await host.close();f.close()})
  await f.subscribe()
  await answered(f)
  agent(f,'take')
  now+=2500
  await f.call(submit(randomUUID()))
  const before=f.frames.length
  host.wake()
  await new Promise(setImmediate)
  assert.equal(signals.at(-1),'review')
  now+=500
  t.mock.timers.tick(500)
  await new Promise(setImmediate)
  assert.equal(signals.at(-1),'ready')
  assert.equal(f.frames.length,before+1)
})
test('close during dispatch waits for callback, rejects new calls and does not reschedule',async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers()
  const f=fixture({wire:(_,p)=>{
    if(p.challenge)return {status:200,challenge:p.challenge}
    entered.resolve()
    return release.promise
  }})
  t.after(f.close)
  await f.subscribe()
  const host=agentHost({server:f.server,grant:issue(f),config:f.config,notify:()=>{}})
  await host.call({...submit(randomUUID()),source:'once'})
  await entered.promise
  const closing=host.close()
  await assert.rejects(host.call({op:'take'}),/stopped/)
  release.resolve({status:503})
  await closing
  host.wake()
  await new Promise(setImmediate)
  assert.equal(f.frames.length,2)
})
