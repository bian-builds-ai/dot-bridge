import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,unlinkSync,rmdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {QueuedBridge} from '../src/queued-bridge.mjs'
import {onebot11} from '../src/onebot11.mjs'
import {SimLink,binding,event} from '../fixtures/ob-simulator.mjs'
const setup=(t,windowMs=0,path=':memory:')=>{
 const b=new QueuedBridge(path,binding,{windowMs})
 t.after(()=>b.close())
 const link=new SimLink(b.db)
 return {b,link,c:onebot11(b,link)}
}
const ok=(id,answer='好了')=>({id,answer,state:'complete',ack:200,sent:1,opened:2,replied:3})
const count=b=>b.db.prepare('SELECT count(*) n FROM ob_box').get().n
test('OneBot private array frame, heartbeat, self event and echoed text',async t=>{
 const {b,c,link}=setup(t)
 const frame={...JSON.parse(event(22,[{type:'text',data:{text:'你好'}}])),raw_message:'你好',font:0,sender:{user_id:10002,nickname:'合成'}}
 assert.equal(c.receive(JSON.stringify({...frame,post_type:'message_sent'})),'rejected')
 assert.equal(c.receive(JSON.stringify({post_type:'meta_event',meta_event_type:'heartbeat'})),'rejected')
 assert.equal(c.receive(JSON.stringify(frame)),'queued')
 const sim=link.request.bind(link)
 link.request=async s=>{
   const x=JSON.parse(s)
   assert.equal(x.action,'send_private_msg')
   assert.deepEqual(x.params,{user_id:10002,message:[{type:'text',data:{text:'好了'}}]})
   assert.equal(x.echo,b.inbox()[0].id)
   return sim(s)
 }
 await b.drain(async r=>ok(r.id),1000,1,c)
 assert.equal(count(b),1)
})
test('lost cloud response, database reopen, immutable membership, no duplicate delivery',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'batch-')),path=join(dir,'state.sqlite')
 const b=new QueuedBridge(path,binding,{windowMs:2200})
 const channel=onebot11(b,new SimLink(b.db))
 channel.receive(event(1,'a'));channel.receive(event(2,'b'))
 b.db.exec('UPDATE jobs SET queued=queued-3000')
 const id=b.next().id
 await assert.rejects(b.step(async r=>{assert.equal(r.text,'a\nb');throw Error('transient')},channel),/transient/)
 b.close()
 const {b:r,c}=setup(t,0,path)
 t.after(()=>{unlinkSync(path);rmdirSync(dir)})
 assert.equal(c.receive(event(2,'b')),'duplicate')
 c.receive(event(3,'c'))
 const seen=[]
 await r.drain(async q=>{seen.push(q.op);return ok(q.id)},1000,1,c)
 assert.deepEqual(seen,['query','submit'])
 assert.equal(r.members(id).length,2)
 assert.equal(count(r),2)
 assert.throws(()=>new QueuedBridge(path,{...binding,peer:'other'}),/wrong_queue/)
})
test('busy retry queries first and never overtakes a waiting batch',async t=>{
 const {b,c}=setup(t)
 c.receive(event(1,'a'));c.receive(event(2,'b'))
 const ids=[],ops=[]
 await b.drain(async q=>{
   ids.push(q.id);ops.push(q.op)
   if(ops.length===1)throw Error('busy')
   if(ops.length===2)return {id:q.id,state:'absent'}
   if(ops.length===3)return {id:q.id,state:'pending'}
   return ok(q.id)
 },1000,1,c)
 assert.deepEqual(ops,['submit','query','submit','query','submit'])
 assert.equal(new Set(ids.slice(0,4)).size,1)
 assert.notEqual(ids[3],ids[4])
 assert.equal(count(b),2)
})
test('ambiguous transport after cloud commit never sends twice',async t=>{
 const {b,c,link}=setup(t)
 c.receive(event(1,'a'))
 const real=link.request.bind(link)
 link.request=async s=>{await real(s);throw Error('lost')}
 await assert.rejects(b.drain(async r=>ok(r.id),1000,1,c),/review_required/)
 await assert.rejects(b.drain(async r=>ok(r.id),1000,1,c),/review_required/)
 assert.equal(count(b),1)
})
test('offline connection recovers before first submit',async t=>{
 const {b,c,link}=setup(t)
 c.receive(event(1,'a'));link.connected=false
 setTimeout(()=>{link.connected=true},20)
 await b.drain(async r=>ok(r.id),1000,2,c)
 assert.equal(count(b),1)
})
test('combined batch rejects expired child after result commit',async t=>{
 const {b,c}=setup(t,2200)
 c.receive(event(1,'a'));c.receive(event(2,'b'))
 b.db.exec('UPDATE jobs SET queued=queued-3000')
 await b.step(async r=>ok(r.id))
 b.db.exec("UPDATE ob_deadline SET until_ms=0 WHERE id IN (SELECT id FROM jobs WHERE phase='joined')")
 await assert.rejects(b.flush(c),/expired/)
 assert.equal(count(b),0)
})
for(const answer of ['书'.repeat(342),'a\0b','书'.repeat(341)+'x'])test('OneBot text preflight '+Buffer.byteLength(answer),async t=>{
 const {b,c}=setup(t)
 c.receive(event(1,'a'))
 const run=b.drain(async r=>ok(r.id,answer),1000,1,c)
 if(Buffer.byteLength(answer)===1024){await run;assert.equal(count(b),1)}
 else{await assert.rejects(run,/text_review_required/);assert.equal(count(b),0)}
})
