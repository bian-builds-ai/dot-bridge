import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as wait} from 'node:timers/promises'
import {createSitesEngine,official,onebotProtocol} from '../index.mjs'
import {controller} from '../sites/controller.mjs'
import {offlineSites} from '../fixtures/sites.mjs'
import * as ob from '../fixtures/ob-simulator.mjs'
import * as qq from '../fixtures/qq-simulator.mjs'
import * as dm from '../fixtures/slack-dm.mjs'

const options={maxWaitMs:0}
const setup=async(t,fault={})=>{
 const lab=await offlineSites(fault)
 t.after(()=>lab.close())
 return lab
}
const run=async(t,lab,binding,protocol)=>{
 const engine=await createSitesEngine({binding,protocol,options},lab)
 t.after(()=>engine.stop())
 return engine
}
for(const type of ['onebot','official','slack']){
 test('Sites private DM: '+type,async t=>{
   const lab=await setup(t)
   const db=new DatabaseSync(':memory:'),out=[]
   t.after(()=>db.close())
   const [binding,protocol,input,box]=type==='onebot'?
     [ob.binding,onebotProtocol(new ob.SimLink(db),ob.binding),(id,text)=>ob.event(id,[{type:'text',data:{text}}]),()=>db.prepare('SELECT target,content FROM ob_box').all()]:
     type==='official'?[qq.binding,official(new qq.FakeBot(db),qq.binding.account),(id,text)=>qq.message(String(id),text),()=>db.prepare('SELECT target,content FROM fake_qq').all()]:
     [dm.binding,dm.slackDM(out),(id,text)=>dm.message(String(id),text),()=>out.map(x=>({target:x.channel,content:x.text}))]
   const e=await run(t,lab,binding,protocol)
   assert.equal(e.receive(input(1,'长'.repeat(181))),false)
   assert.equal(e.receive(input(2,'first')),true)
   assert.equal(e.receive(input(2,'replay')),false)
   assert.equal(e.receive(input(3,'second')),true)
   await e.tick()
   assert.equal(await lab.answer('ready'),'first\nsecond')
   assert.equal(lab.events.length,1)
   const id=lab.events[0]
   assert.equal(lab.journal.read(),id)
   await assert.rejects(lab.device.confirm(id),/denied/)
   await assert.rejects(lab.device.close())
   await wait(800)
   await e.tick()
   assert.equal(await e.stop(),true)
   assert.deepEqual(box().map(r=>[r.target,r.content]),[[type==='slack'?'dm-demo':binding.peer,'ready']])
   assert.equal(lab.journal.read(),null)
   assert.equal((await lab.device.status()).pendingId,null)
 })
}
for(const [name,fault] of [['lost POST receipt',{lost:true}],['failed callback',{code:503}]]){
 test(name+' locks restart without resubmit',async t=>{
   const lab=await setup(t,fault),out=[],protocol=dm.slackDM(out)
   const e=await run(t,lab,dm.binding,protocol)
   e.receive(dm.message('1','hello'))
   await assert.rejects(e.tick())
   assert.equal(await e.stop(),false)
   await assert.rejects(createSitesEngine({binding:dm.binding,protocol},lab),/review_required/)
   lab.journal.remove()
   await assert.rejects(createSitesEngine({binding:dm.binding,protocol},lab),/review_required/)
   assert.equal(lab.events.length,1)
   assert.equal(out.length,0)
 })
}
test('unknown platform receipt retains answer and never retries',async t=>{
 const lab=await setup(t),protocol=dm.slackDM([])
 let attempts=0
 protocol.send=async()=>{attempts++;throw Error('unknown')}
 const e=await run(t,lab,dm.binding,protocol)
 e.receive(dm.message('1','hello'))
 await e.tick()
 await lab.answer('keep me')
 await wait(800)
 await assert.rejects(e.tick(),/review_required/)
 await e.tick()
 assert.equal(await e.stop(),false)
 assert.equal(e.stopReport.uncertainDeliveries,1)
 assert.equal((await lab.device.query(lab.journal.read(),true)).answer,'keep me')
 assert.equal(attempts,1)
})
test('180-unit combined limit splits; async cleanup fences next submit',async t=>{
 let release
 const gate=new Promise(r=>release=r)
 const lab=await setup(t,{beforeForget:()=>gate}),out=[]
 const e=await run(t,lab,dm.binding,dm.slackDM(out))
 for(const id of ['甲','乙'])assert.ok(e.receive(dm.message(id,id.repeat(90))))
 await e.tick()
 assert.equal(await lab.answer('first'),'甲'.repeat(90))
 await wait(800)
 await e.tick()
 try{await e.tick();assert.equal(lab.events.length,1)}finally{release()}
 await Promise.all([...e.cleaning])
 await e.tick()
 assert.equal(await lab.answer('second'),'乙'.repeat(90))
 await wait(800)
 await e.tick()
 assert.equal(await e.stop(),true)
 assert.equal(out.length,2)
})
test('panel message cannot be taken over by platform engine',async t=>{
 const lab=await setup(t)
 const {id}=await lab.device.send('panel')
 await lab.answer('mine')
 await assert.rejects(lab.device.confirm(id,true),/denied/)
 await assert.rejects(createSitesEngine({binding:dm.binding,protocol:dm.slackDM([])},lab),/review_required/)
 await lab.device.confirm(id)
})
test('manual panel never displays or confirms a platform reply',async t=>{
 const lab=await setup(t),e=await run(t,lab,dm.binding,dm.slackDM([]))
 e.receive(dm.message('pending','hello'))
 await e.tick()
 await lab.answer('pending review')
 const act=controller(lab.device,lab.journal,()=>{})
 const state=await act({op:'status'})
 assert.equal(state.phase,'review')
 assert.equal(state.answer,undefined)
 assert.equal((await act({op:'confirm',id:lab.journal.read()})).phase,'locked')
 assert.equal(await e.stop(),false)
})
test('missing explicit fixture cannot fall back to local credentials',async()=>{
 await assert.rejects(createSitesEngine({binding:dm.binding,protocol:dm.slackDM([])},undefined),/invalid_fixture/)
})
test('failed confirmation hook keeps the platform reply until reconciliation',async t=>{
 const lab=await setup(t),out=[],protocol=dm.slackDM(out)
 let allow=false
 protocol.confirmed=()=>{if(!allow)throw Error('hold')}
 const e=await run(t,lab,dm.binding,protocol)
 e.receive(dm.message('one','hello'))
 await e.tick()
 await lab.answer('pending review')
 await wait(800)
 await e.tick()
 const id=lab.journal.read()
 assert.equal((await lab.device.status()).pendingId,id)
 assert.equal(e.retryConfirmation(id),false)
 allow=true
 assert.equal(e.retryConfirmation(id),true)
 assert.equal(await e.stop(),true)
 assert.equal(lab.journal.read(),null)
 assert.equal(out.length,1)
})
