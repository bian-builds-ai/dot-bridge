// Standalone example of a fictional direct-message protocol. No real accounts.
import {createSitesEngine} from '../index.mjs'
import {offlineSites} from '../fixtures/sites.mjs'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'

const binding={adapter:'postcard',account:'demo-inbox',peer:'demo-friend'}
const out=[]
const protocol={
 name:binding.adapter,
 decode(e,b){
   if(e?.to!==b.account||e.from!==b.peer||e.type!=='private-text'||e.attachments)return null
   return {...b,kind:'friend',direction:'inbound',source:e.id,text:e.body}
 },
 async send({answer},b){
   // A real adapter must wait for the platform's matching receipt.
   out.push({to:b.peer,answer})
   return 'demo-receipt-'+out.length
 }
}
const lab=await offlineSites()
const engine=await createSitesEngine({binding,protocol,options:{maxWaitMs:0}},lab)
try{
 for(const [id,body] of [['one','Hello'],['two','Still there?']]){
   assert.ok(engine.receive({to:'demo-inbox',from:'demo-friend',type:'private-text',id,body}))
 }
 await engine.tick()
 assert.equal(await lab.answer('Yes!'),'Hello\nStill there?')
 await wait(800)
 await engine.tick()
 assert.equal(await engine.stop(),true)
 assert.deepEqual(out,[{to:'demo-friend',answer:'Yes!'}])
 console.log('PASS 2 private inputs → 1 Sites event → 1 confirmed reply (offline)')
}finally{await engine.stop();lab.close()}
