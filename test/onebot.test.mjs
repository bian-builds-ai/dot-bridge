import test from 'node:test'
import assert from 'node:assert/strict'
import {Bridge} from '../src/bridge.mjs'
import {onebot11} from '../src/onebot11.mjs'
import {SimLink,binding,event} from '../fixtures/ob-simulator.mjs'
import {Adapter} from '../src/adapter.mjs'
import {FakeBot,binding as qq,message} from '../fixtures/qq-simulator.mjs'
import {official} from '../src/qq-official.mjs'
const reply=async({id})=>({id,state:'complete',ack:200,sent:1,opened:2,replied:3,answer:'[CQ:at,qq=all]'})
function setup(t){
  const b=new Bridge(':memory:',binding)
  t.after(()=>b.close())
  const link=new SimLink(b.db)
  let clock=100000
  const options={now:()=>clock,ttl:5000,timeout:40}
  const a=onebot11(b,link,options)
  return {b,a,link,options,tick:n=>clock+=n}
}
test('OneBot rejects non-friend, malformed, foreign, mixed media, CQ and self',t=>{
  const {a,b}=setup(t)
  const m=JSON.parse(event(1,'hi',100))
  for(const p of [{post_type:'message_sent'},{message_type:'group'},{sub_type:'other'},{sub_type:'group'},
    {self_id:8},{user_id:9,sender:{user_id:9}},{sender:{}},{user_id:10001,sender:{user_id:10001}},
    {message_id:2147483648},{message:'[CQ:image,file=x]'},{message:[{type:'image'}]},{time:106},{time:95}])
    assert.equal(a.receive(JSON.stringify({...m,...p})),'rejected')
  assert.equal(a.receive('broken'),'rejected')
  assert.equal(b.next(),undefined)
})
test('signed id, escaping, replay, collision and text-only output',async t=>{
  const {a,b}=setup(t)
  assert.equal(a.receive(event(-2,'a&amp;b',100)),'queued')
  assert.equal(a.receive(event(-2,[{type:'text',data:{text:'a&b'}}],100)),'duplicate')
  assert.equal(a.receive(event(-2,'c',100)),'conflict')
  await b.drain(reply)
  await a.flush()
  await a.flush()
  assert.deepEqual(b.db.prepare('SELECT content FROM ob_box').all().map(r=>r.content),['[CQ:at,qq=all]'])
})
test('expired at queue and before send, replay cannot extend deadline',async t=>{
  const {a,b,tick}=setup(t)
  a.receive(event(1,'x',100))
  const id=b.next().id
  await b.drain(reply)
  tick(5000)
  assert.equal(a.receive(event(1,'x',105)),'duplicate')
  assert.throws(()=>a.check(id),/expired/)
  await assert.rejects(a.flush(),/expired/)
  assert.equal(b.db.prepare('SELECT COUNT(*) n FROM ob_box').get().n,0)
})
test('disconnect before dispatch resumes once after reconnect',async t=>{
  const {a,b,link,options}=setup(t)
  a.receive(event(1,'x',100))
  await b.drain(reply)
  link.connected=false
  await assert.rejects(a.flush(),/disconnected/)
  link.connected=true
  await onebot11(b,link,options).flush()
  await a.flush()
  assert.equal(b.db.prepare('SELECT COUNT(*) n FROM ob_box').get().n,1)
})
for(const reason of ['echo','retcode','status','data','lost','timeout'])test('uncertain receipt blocks retry '+reason,async t=>{
  const {a,b,link,options}=setup(t)
  a.receive(event(1,'x',100))
  await b.drain(reply)
  const real=link.request.bind(link)
  link.request=async frame=>{
    const ack=JSON.parse(await real(frame))
    if(reason==='lost')throw Error('disconnected')
    if(reason==='timeout')return new Promise(()=>{})
    return JSON.stringify({...ack,[reason]:null})
  }
  await assert.rejects(a.flush(),/review_required/)
  await assert.rejects(onebot11(b,link,options).flush(),/review_required/)
  assert.equal(b.db.prepare('SELECT COUNT(*) n FROM ob_box').get().n,1)
})
test('switch protocol without crossing routes, even with same source',async t=>{
  const {b,a}=setup(t)
  const other=new Bridge(':memory:',qq)
  other.db.close()
  other.db=b.db
  const c=new Adapter(other,official(new FakeBot(b.db),qq.account))
  a.receive(event(1,'one',100))
  c.receive(message('1','two'))
  await other.drain(reply)
  await c.flush()
  assert.equal(b.inbox().length,0)
  await b.drain(reply)
  await a.flush()
  assert.equal(b.db.prepare('SELECT target FROM ob_box').get().target,binding.peer)
  assert.equal(b.db.prepare('SELECT target FROM fake_qq').get().target,qq.peer)
})
