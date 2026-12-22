import test from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {randomUUID} from 'node:crypto'
import {createSitesEngine} from '../index.mjs'
import {offlineSites} from '../fixtures/sites.mjs'
import {binding,slackDM,message} from '../fixtures/slack-dm.mjs'
import {controller} from '../sites/controller.mjs'
import worker from '../sites/worker.mjs'

async function setup(t,fault={}){
 const lab=await offlineSites(fault)
 t.after(()=>lab.close())
 return lab
}
for(const initial of [true,false])test('cancel fences late '+(initial?'initial':'renewal')+' challenge',async t=>{
 const fault={unsubscribed:initial}
 const lab=await setup(t,fault)
 const start=Promise.withResolvers(),gate=Promise.withResolvers()
 fault.challenge=()=>{start.resolve();return gate.promise}
 const pending=lab.subscribe()
 await start.promise
 assert.ok((await lab.unsubscribe()).result)
 gate.resolve()
 assert.ok((await pending).error)
 assert.equal((await lab.device.status()).active,false)
 await assert.rejects(lab.device.send('blocked'))
 assert.equal(lab.events.length,0)
 assert.ok((await lab.subscribe()).result.id)
 assert.ok((await lab.device.status()).active)
})
test('new subscribe after cancel wins over the original pending challenge',async t=>{
 const fault={unsubscribed:true}
 const lab=await setup(t,fault)
 const start=Promise.withResolvers(),gate=Promise.withResolvers()
 fault.challenge=()=>{start.resolve();return gate.promise}
 const old=lab.subscribe()
 await start.promise
 await lab.unsubscribe()
 delete fault.challenge
 const fresh=await lab.subscribe()
 assert.ok(fresh.result.id)
 gate.resolve()
 assert.ok((await old).error)
 const s=await lab.device.status()
 assert.ok(s.active)
 assert.equal(s.renewals,0)
 assert.equal(s.expiry,Date.parse(fresh.result.refreshBefore))
})

async function delivered(t,fault){
 const lab=await setup(t,fault),out=[]
 const config={binding,protocol:slackDM(out),options:{maxWaitMs:0}}
 const engine=await createSitesEngine(config,lab)
 t.after(()=>engine.stop())
 assert.ok(engine.receive(message('msg','hello')))
 await engine.tick()
 await lab.answer('good')
 await wait(800)
 await engine.tick()
 assert.equal(out.length,1)
 return {lab,engine,config,out}
}
const loss=()=>{throw Error('lost_response')}
for(const [name,fault] of [['3.3 second cleanup',{beforeForget:()=>wait(3300)}],['missing response',{afterForget:loss}]]){
 test(name+' resolves without another delivery',async t=>{
   const {engine,lab,config,out}=await delivered(t,fault)
   assert.equal(await engine.stop(),true)
   assert.equal(lab.journal.read(),null)
   assert.equal((await lab.device.status()).pendingId,null)
   const next=await createSitesEngine(config,lab)
   assert.ok(await next.stop())
   assert.equal(out.length,1)
   assert.equal(lab.events.length,1)
 })
}
test('restart recovers only matching erased receipt after both responses lost',async t=>{
 const fault={afterForget:loss,afterReceipt:loss}
 const {engine,lab,config,out}=await delivered(t,fault)
 assert.equal(await engine.stop(),false)
 const id=lab.journal.read()
 assert.equal(id,lab.events[0])
 delete fault.afterReceipt
 delete fault.afterForget
 assert.ok(await lab.device.erased(id,true))
 assert.equal(await lab.device.erased(id,false),false)
 assert.equal(await lab.device.erased(randomUUID(),true),false)
 await assert.rejects(lab.device.confirm(id,false))
 await lab.device.confirm(id,true)
 const panel=controller(lab.device,lab.journal,()=>{})
 assert.equal((await panel({op:'status'})).phase,'review')
 assert.equal(lab.journal.read(),id)
 const next=await createSitesEngine(config,lab)
 assert.ok(await next.stop())
 assert.equal(lab.journal.read(),null)
 assert.equal(out.length,1)
})
test('no cleanup commit retains review even after restart',async t=>{
 const {engine,config,lab}=await delivered(t,{beforeForget:loss})
 assert.equal(await engine.stop(),false)
 assert.equal(await lab.device.erased(lab.events[0],true),false)
 await assert.rejects(createSitesEngine(config,lab),/review_required/)
 assert.equal((await lab.device.query(lab.events[0],true)).answer,'good')
})
test('panel recovery handles committed cleanup without deleting a newer message',async t=>{
 const fault={afterForget:loss}
 const lab=await setup(t,fault)
 const panel=()=>controller(lab.device,lab.journal,()=>{})
 const act=panel()
 const {id}=await act({op:'send',text:'test'})
 await lab.answer('yes')
 assert.equal((await act({op:'status'})).phase,'complete')
 assert.equal((await act({op:'confirm',id})).phase,'offline')
 assert.equal(lab.journal.read(),id)
 assert.equal((await panel()({op:'status'})).phase,'ready')
 assert.equal(lab.journal.read(),null)
 delete fault.afterForget
 const next=await lab.device.send('new')
 await lab.device.confirm(id)
 assert.equal((await lab.device.status()).pendingId,next.id)
})
const url='https://example.invalid'
function post(path,body,headers={}){
 return new Request(url+path,{method:'POST',headers,body,duplex:'half'})
}
function stream(...chunks){
 return new ReadableStream({start(c){for(const b of chunks)c.enqueue(Buffer.from(b));c.close()}})
}
const init=JSON.stringify({id:1,method:'initialize',jsonrpc:'2.0',extra:'汉字'})
const exact=init+' '.repeat(16384-Buffer.byteLength(init))
test('actual byte limit, chunk boundaries, absent or understated Content-Length',async()=>{
 const status=async(...args)=>(await worker.fetch(post('/mcp',...args),{})).status
 assert.equal(await status(stream(init,exact.slice(init.length))),200)
 assert.equal(await status(stream(exact,' ')),413)
 assert.equal(await status(stream(exact,' '),{'content-length':'10'}),413)
 assert.equal(await status(' '.repeat(20000)),413)
 assert.equal(await status('{}',{'content-length':'20000'}),413)
 assert.equal(await status(stream([255])),400)
 assert.equal(await status('{'),400)
 assert.equal(await status(JSON.stringify({id:1,method:'events/list'})),403)
})
test('reject invalid device and owner headers without consuming body',async()=>{
 for(const path of ['/device','/owner']){
   const req=post(path,'not JSON')
   assert.equal((await worker.fetch(req,{})).status,403)
   assert.equal(req.bodyUsed,false)
 }
 const req=post('/device',stream(exact,' '),{'x-bridge-key':'a'.repeat(64)})
 assert.equal((await worker.fetch(req,{})).status,413)
})
test('a new paired device cannot claim the previous device receipt',async t=>{
 const lab=await setup(t)
 const {id}=await lab.device.send('test')
 await lab.answer('ok')
 await lab.device.confirm(id)
 assert.ok(await lab.device.erased(id))
 await lab.device.close()
 const next=await lab.pairDevice()
 assert.notEqual(next.fp,lab.device.fp)
 assert.equal(await next.erased(id),false)
 await assert.rejects(next.confirm(id))
 await assert.rejects(lab.device.erased(id),/denied/)
})
test('SQLite failure after proof insertion rolls back both markers',async t=>{
 let db
 const lab=await setup(t,{afterPair:x=>{db=x}})
 const {id}=await lab.device.send('test')
 await lab.answer('keep')
 db.exec("CREATE TRIGGER abort_clear BEFORE UPDATE OF mid ON device WHEN NEW.mid IS NULL BEGIN SELECT RAISE(ABORT,'injected'); END")
 await assert.rejects(lab.device.confirm(id))
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM seen').get().n,0)
 assert.equal(await lab.device.erased(id),false)
 assert.equal((await lab.device.query(id)).answer,'keep')
 db.exec('DROP TRIGGER abort_clear')
 await lab.device.confirm(id)
 assert.ok(await lab.device.erased(id))
})
test('invalid device and owner headers take precedence over declared length',async()=>{
 for(const path of ['/device','/owner']){
   const req=post(path,' '.repeat(20000),{'content-length':'20000'})
   assert.equal((await worker.fetch(req,{})).status,403)
   assert.equal(req.bodyUsed,false)
 }
 const valid=post('/owner',' '.repeat(20000),{origin:url,'x-bridge':'14','oai-authenticated-user-id':'demo','content-length':'20000'})
 assert.equal((await worker.fetch(valid,{})).status,413)
 assert.equal(valid.bodyUsed,false)
})
