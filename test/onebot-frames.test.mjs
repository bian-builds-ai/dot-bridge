import test from 'node:test'
import assert from 'node:assert/strict'
import {OneBotFrames} from '../src/onebot-frames.mjs'
import {QueuedBridge} from '../src/queued-bridge.mjs'
import {onebot11} from '../src/onebot11.mjs'
import {event,binding,SimLink} from '../fixtures/ob-simulator.mjs'
const lifecycle=JSON.stringify({self_id:10001,post_type:'meta_event',meta_event_type:'lifecycle',sub_type:'connect'})
const request=JSON.stringify({echo:'unique',action:'send_private_msg'})
test('OneBot universal frame stream with interleaved heartbeat and mismatched echo',async t=>{
 const b=new QueuedBridge(':memory:',binding,{windowMs:0})
 t.after(()=>b.close())
 const sim=new SimLink(b.db)
 const link=new OneBotFrames(binding.account,async frame=>{
   assert.equal(link.receive(JSON.stringify({self_id:10001,post_type:'meta_event',meta_event_type:'heartbeat',status:{online:true}})),'meta')
   assert.equal(link.receive('{"echo":"wrong"}'),'ignored')
   assert.equal(link.receive(await sim.request(frame)),'response')
 })
 const channel=onebot11(b,link)
 assert.equal(link.receive(event(1,'hello'),channel.receive),'ignored')
 link.receive(lifecycle)
 assert.equal(link.receive(event(1,'hello'),channel.receive),'queued')
 await b.drain(async r=>({state:'complete',id:r.id,ack:200,sent:1,opened:2,replied:3,answer:'hello'}),1000,1,channel)
 assert.equal(b.db.prepare('SELECT state FROM delivery').get().state,'confirmed')
})
test('account drift closes dispatcher with unresolved delivery',async()=>{
 const link=new OneBotFrames(binding.account,()=>{})
 link.receive(lifecycle)
 const p=link.request(request)
 assert.equal(link.receive('{"self_id":10003,"post_type":"message"}'),'foreign')
 await assert.rejects(p,/disconnected/)
 assert.equal(link.connected,false)
})
test('timeout does not accept stale echo',async()=>{
 const link=new OneBotFrames(binding.account,()=>{},5)
 link.receive(lifecycle)
 await assert.rejects(link.request(request),/timeout/)
 assert.equal(link.receive('{"echo":"unique"}'),'ignored')
})
