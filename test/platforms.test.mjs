import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as wait} from 'node:timers/promises'
import {createEngine,createLocalConnector,official,onebotProtocol} from '../index.mjs'
import * as ob from '../fixtures/ob-simulator.mjs'
import * as qq from '../fixtures/qq-simulator.mjs'
import * as dm from '../fixtures/slack-dm.mjs'

const fixtures=[
  db=>({
    binding:ob.binding,protocol:onebotProtocol(new ob.SimLink(db),ob.binding),
    input:(id,text)=>ob.event(id,[{type:'text',data:{text}}]),
    inbox:()=>db.prepare('SELECT target, content FROM ob_box').all().map(r=>[r.target,r.content])
  }),
  db=>({
    binding:qq.binding,protocol:official(new qq.FakeBot(db),qq.binding.account),
    input:(id,text)=>qq.message(String(id),text),
    inbox:()=>db.prepare('SELECT target, content FROM fake_qq').all().map(r=>[r.target,r.content])
  }),
  ()=>{
    const out=[]
    return {binding:dm.binding,protocol:dm.slackDM(out),input:(id,text)=>dm.message(String(id),text),
      inbox:()=>out.map(r=>[r.channel==='dm-demo'?dm.binding.peer:null,r.text])}
  }
]

test('one core routes identical IDs across three isolated protocols',async t=>{
  const runs=fixtures.map(make=>{
    const db=new DatabaseSync(':memory:')
    const {binding,protocol,input,inbox}=make(db)
    const local=createLocalConnector()
    const engine=createEngine({binding,protocol,call:local.call,options:{maxWaitMs:0}})
    t.after(async()=>{await engine.stop();local.close();db.close()})
    return {binding,input,inbox,engine,r:local.responder}
  })
  for(const {binding,input,engine,r} of runs){
    assert.equal(engine.receive(input(1,'验证码')),false)
    assert.ok(engine.receive(input(1,'first')))
    assert.equal(engine.receive(input(1,'again')),false)
    assert.ok(engine.receive(input(2,'second')))
    await engine.tick()
    const event=r.event()
    assert.deepEqual(Object.keys(event),['eventId'])
    assert.equal(r.read(event.eventId),'first\nsecond')
    r.reply(event.eventId,'reply '+binding.adapter)
  }
  await wait(800)
  for(const {engine,inbox,binding} of runs){
    await engine.tick()
    assert.deepEqual(inbox(),[[binding.peer,'reply '+binding.adapter]])
    assert.equal(engine.done,2)
    assert.equal(engine.sent,1)
    assert.equal(engine.deadlines.size,0)
  }
})

function setup(t,protocol,call){
  const engine=createEngine({binding:dm.binding,protocol,call,options:{maxWaitMs:0}})
  t.after(()=>engine.stop())
  return engine
}
const result=(id,answer='ok')=>({id,state:'complete',answer,ack:200,sent:1,opened:2,replied:3})
test('DM fixture rejects incorrect team, bot, stranger, channel and rich content',t=>{
  const e=setup(t,dm.slackDM([]),async()=>assert.fail())
  const raw=dm.message('1','hello')
  for(const patch of [{channel_type:'channel'},{channel:'elsewhere'},{bot_id:'bot'},{user:'other'},
    {subtype:'message_changed'},{thread_ts:'0'},{files:[]},{attachments:[]}]){
    assert.equal(e.receive({...raw,event:{...raw.event,...patch}}),false)
  }
  assert.equal(e.receive({...raw,team_id:'elsewhere'}),false)
  assert.equal(e.accepted,0)
})
test('head reply cannot outlive a merged child',async t=>{
  const out=[],proto=dm.slackDM(out),decode=proto.decode
  proto.decode=raw=>({...decode(raw),expiresAt:Date.now()+(raw.event_id==='2'?80:30000)})
  const e=setup(t,proto,async({op,id})=>{
    if(op==='submit'){await wait(120);return result(id)}
    return {id,state:'absent'}
  })
  assert.ok(e.receive(dm.message('1','first')))
  assert.ok(e.receive(dm.message('2','second')))
  await assert.rejects(e.tick(),/expired/)
  assert.deepEqual(out,[])
})
test('untrusted reply cannot override destination or leak sensitive text',async t=>{
  const out=[]
  const e=setup(t,dm.slackDM(out),async({op,id})=>op==='submit'?{...result(id,'密码'),peer:'elsewhere'}:{id,state:'absent'})
  assert.ok(e.receive(dm.message('1','hello')))
  await assert.rejects(e.tick(),/blocked/)
  assert.deepEqual(out,[])
})
test('unknown delivery stops the custom driver after one attempt',async t=>{
  let count=0
  const protocol={...dm.slackDM([]),async send(){count++;throw Error('lost')}}
  const e=setup(t,protocol,async({op,id})=>op==='submit'?result(id):{id,state:'absent'})
  assert.ok(e.receive(dm.message('1','hello')))
  await assert.rejects(e.tick(),/review_required/)
  await e.tick()
  assert.equal(count,1)
  assert.equal(e.receive(dm.message('2','later')),false)
})
test('driver and binding must match',()=>{
  assert.throws(()=>createEngine({binding:dm.binding,protocol:{name:'different'},call(){}}),/wrong_binding/)
})
