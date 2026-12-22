import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {loopback} from '../fixtures/v8-loopback.mjs'
import {binding,slackDM} from '../fixtures/slack-dm.mjs'

const client=await loopback()
const {f,init,rpc,request}=client
try{
  assert.equal((await init()).status,200)
  assert.equal((await rpc('tools/list')).data.result.tools.length,2)
  const subscription=f.subscription()
  assert.ok((await rpc('events/subscribe',subscription)).data.result.id)
  const id=randomUUID()
  await f.call({op:'submit',id,text:'Hello from loopback'})
  assert.equal(await f.dispatch(),'delivered')
  const {eventId}=JSON.parse(f.frames.at(-1).body)
  const read=await rpc('tools/call',{name:'read_event',arguments:{eventId}})
  assert.equal(JSON.parse(read.data.result.content[0].text).text,'Hello from loopback')
  const reply=await rpc('tools/call',{name:'reply_event',arguments:{eventId,text:'Synthetic reply'}})
  assert.ok(reply.data.result)
  const result=await f.call({op:'query',id})
  assert.equal(result.answer,'Synthetic reply')
  const inbox=[]
  const receipt=await slackDM(inbox).send({id,peer:binding.peer,answer:result.answer},binding)
  assert.equal(inbox.length,1)
  f.acknowledgeDelivery({binding,id,receipt})
  assert.equal((await f.call({op:'forget',id})).state,'erased')
  delete subscription.delivery.secret
  assert.deepEqual((await rpc('events/unsubscribe',subscription)).data.result,{})
  assert.equal((await request(null,{method:'DELETE'})).status,204)
  console.log('Loopback MCP: initialized, subscribed, read and replied once, unsubscribed and closed.')
}finally{await client.close()}
