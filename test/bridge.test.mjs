import test from 'node:test'
import assert from 'node:assert/strict'
import {Bridge} from '../src/bridge.mjs'
import {binding,normalize,sample} from '../fixtures/mock.mjs'
import {mkdtempSync,unlinkSync,rmdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const event=i=>normalize(sample('id'+i,'hello'+i))
const fresh=()=>new Bridge(':memory:',binding)
const result=id=>({id,state:'complete',sent:1,opened:2,replied:3,ack:200,answer:'hello'})
test('reject group, stranger, self, file, wrong account and malformed text',()=>{
 const db=fresh()
 for(const patch of [{kind:'group'},{groupOpenid:'group'},{senderId:'stranger',author:{id:'stranger'}},{senderId:binding.account,author:{id:binding.account}},{outgoing:true},{botId:'other'},{attachments:[{}]},{content:' '},{content:'x'.repeat(501)}]){
 assert.equal(db.accept(normalize({...sample('a','b'),...patch})),'rejected')}
 assert.equal(db.next(),undefined);db.close()
})
test('source replay and collision',()=>{
 const db=fresh();db.accept(event(1))
 assert.equal(db.accept(event(1)),'duplicate')
 assert.equal(db.accept({...event(1),text:'changed'}),'conflict')
 db.close()
})
test('SQLite restart after ambiguous submission, FIFO and fixed reply target',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'queue-')),path=join(dir,'test.sqlite')
 t.after(()=>{unlinkSync(path);rmdirSync(dir)})
 let db=new Bridge(path,binding)
 db.accept(event(1));db.accept(event(2))
 const first=db.next().id
 await assert.rejects(db.step(async()=>{throw Error('transient')}))
 db.close();db=new Bridge(path,binding)
 const ops=[]
 const rows=await db.drain(async q=>{ops.push(q.op);return {...result(q.id),peer:'other'}})
 assert.deepEqual(ops,['query','submit'])
 assert.equal(rows[0].id,first)
 assert.deepEqual(rows.map(r=>r.source),['id1','id2'])
 assert.ok(rows.every(r=>r.peer===binding.peer))
 db.close()
})
test('transient failure then absent, same id for retry',async()=>{
 const db=fresh();db.accept(event(1))
 const list=[]
 await db.drain(async q=>{list.push(q);if(list.length===1)throw Error('transient');return q.op==='query'?{id:q.id,state:'absent'}:result(q.id)},1000,1)
 assert.deepEqual(list.map(x=>x.op),['submit','query','submit'])
 assert.equal(new Set(list.map(x=>x.id)).size,1);db.close()
})
test('mismatch and bad ack cannot be delivered',async()=>{
 const db=fresh();db.accept(event(1))
 await assert.rejects(db.step(async()=>result('wrong')),/unmatched/)
 await assert.rejects(db.step(async q=>({...result(q.id),ack:500})),/invalid_result/)
 assert.equal(db.inbox().length,0);db.close()
})
test('deadline preserves pending without new submission',async()=>{
 const db=fresh();db.accept(event(1))
 let submits=0
 await assert.rejects(db.drain(async q=>{if(q.op==='submit')submits++;return {id:q.id,state:'pending'}},40,4),/deadline/)
 assert.equal(submits,1);assert.equal(db.next().phase,'waiting');db.close()
})
test('failed delivery blocks next item',async()=>{
 const db=fresh();db.accept(event(1));db.accept(event(2))
 await assert.rejects(db.step(async q=>({id:q.id,state:'failed'})),/review_required/)
 assert.equal(db.next().phase,'failed');db.close()
})
