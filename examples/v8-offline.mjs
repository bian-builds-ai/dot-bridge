import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {createEngine} from '../index.mjs'
import {binding,message,slackDM} from '../fixtures/slack-dm.mjs'
import {fixture} from '../fixtures/v8-demo.mjs'

const demo=fixture(),out=[]
const engine=createEngine({binding,protocol:slackDM(out),call:demo.call,includeBatch:true,
  acknowledgeDelivery:demo.acknowledgeDelivery,options:{maxWaitMs:0}})
try{
  assert.ok((await demo.subscribe()).result)
  assert.ok(engine.receive(message('first','Hi')))
  assert.ok(engine.receive(message('second','How are you?')))
  await engine.tick()
  assert.equal(demo.recover()[0].inputIds.length,2)
  assert.equal(await demo.dispatch(),'delivered')
  const {eventId}=JSON.parse(demo.frames.at(-1).body)
  const data=await demo.tool('read_event',{eventId})
  assert.equal(JSON.parse(data.result.content[0].text).text,'Hi\nHow are you?')
  assert.ok((await demo.tool('reply_event',{eventId,text:'Doing well!'})).result)
  await wait(800)
  await engine.tick()
  assert.equal(await engine.stop(),true)
  assert.deepEqual(out.map(row=>row.text),['Doing well!'])
  assert.deepEqual(demo.recover(),[])
  assert.ok((await demo.unsubscribe()).result)
  console.log('V8 offline: 2 inputs, 1 signed event, 1 synthetic reply, 1 confirmed delivery.')
}finally{await engine.stop();demo.close()}
