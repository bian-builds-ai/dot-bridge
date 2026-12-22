import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {createWorker} from '../sites/worker.mjs'

function fresh(t){
 let callbacks=0
 const worker=createWorker(async()=>{callbacks++;throw Error('unexpected offline callback')})
 t.after(()=>assert.equal(callbacks,0))
 const db=new DatabaseSync(':memory:')
 t.after(()=>db.close())
 function prepare(q,args=[]){
   return {bind:(...v)=>prepare(q,v),first:()=>db.prepare(q).get(...args),run:()=>({meta:db.prepare(q).run(...args)})}
 }
 const env={DB:{prepare,batch:list=>list.map(x=>x.run())}}
 const origin='https://example.invalid'
 const post=(path,headers,data)=>worker.fetch(new Request(origin+path,{method:'POST',headers,body:JSON.stringify(data)}),env)
 const rpc=(method,who,params={})=>post('/mcp',who?{'oai-authenticated-user-id':who}:{},{jsonrpc:'2.0',id:1,method,params})
 const device=op=>post('/device',{'x-bridge-key':'a'.repeat(64)},{op})
 const tables=()=>db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name)
 assert.deepEqual(tables(),[])
 const owner=op=>post('/owner',{'oai-authenticated-user-id':'owner',origin,'x-bridge':'14'},{op})
 return {db,rpc,device,tables,owner}
}

test('new private Site advertises static event schema before pairing, without granting access',async t=>{
 const {db,rpc}=fresh(t)
 assert.equal((await rpc('events/list')).status,403)
 for(const method of ['initialize','tools/list','events/list']){
   const response=await rpc(method,'indexer')
   assert.equal(response.status,200)
   if(method==='events/list')assert.equal((await response.json()).result.events[0].name,'bridge.c14.message')
 }
 assert.equal(db.prepare('SELECT count(*) n FROM binding').get().n,0)
 for(const m of ['events/subscribe','events/unsubscribe','tools/call'])assert.equal((await rpc(m,'indexer')).status,403)
 const owner='owner'
 const digest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(owner))).toString('hex')
 db.prepare('INSERT INTO binding VALUES(1,?)').run(digest)
 assert.equal((await rpc('events/list','indexer')).status,403)
 assert.equal((await rpc('events/list',owner)).status,200)
})

for(const method of ['events/subscribe','events/unsubscribe','tools/call','unknown']){
 test('first authenticated MCP request without binding: '+method,async t=>{
   const {rpc,tables}=fresh(t)
   const params=method==='tools/call'?{name:'c14_read',arguments:{}}:
     {name:'bridge.c14.message',delivery:{mode:'webhook',url:'https://example.invalid/callback'}}
   assert.equal((await rpc(method,'indexer',params)).status,403)
   assert.deepEqual(tables(),[])
   assert.equal((await rpc('events/list','indexer')).status,200)
   assert.equal((await rpc(method,'indexer',params)).status,403)
 })
}

for(const op of ['status','close','submit','query','receipt','forget']){
 test('first unpaired device request: '+op,async t=>{
   const {device,rpc,tables}=fresh(t)
   assert.equal((await device(op)).status,403)
   assert.deepEqual(tables(),[])
   await rpc('events/list','indexer')
   assert.equal((await device(op)).status,403)
   assert.deepEqual(tables(),['binding'])
   assert.equal((await device('pair')).status,200)
   assert.equal((await device('status')).status,403)
 })
}

test('existing broken tables still report unavailable',async t=>{
 const {db,rpc,device}=fresh(t)
 db.exec('CREATE TABLE binding(broken); CREATE TABLE device(broken)')
 assert.equal((await rpc('tools/call','indexer')).status,503)
 assert.equal((await device('status')).status,503)
})

for(const op of ['approve','revoke','refresh']){
 test('first owner action does not claim an empty site: '+op,async t=>{
   const {owner,db}=fresh(t)
   assert.equal((await owner(op)).status,op==='refresh'?200:403)
   for(const table of ['binding','device','watch14'])
     assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,0)
 })
}

test('storage failure is not a pairing denial',async t=>{
 const {rpc,device,db}=fresh(t)
 db.prepare=()=>{throw Error('offline')}
 assert.equal((await rpc('events/subscribe','indexer')).status,503)
 assert.equal((await device('query')).status,503)
})

// C17-4: document the existing partial-schema ambiguity, not a desired error contract.
test('discovery alone leaves a valid empty binding table and grants no access',async t=>{
 const {db,rpc,tables}=fresh(t)
 const r=await rpc('events/list','demo')
 assert.equal(r.status,200)
 assert.equal((await r.json()).result.events[0].name,'bridge.c14.message')
 assert.deepEqual(tables(),['binding'])
 assert.equal(db.prepare('SELECT COUNT(*) n FROM binding').get().n,0)
 const denied=await rpc('tools/call','demo',{name:'c14_identity_status'})
 assert.equal(denied.status,403)
 assert.deepEqual(await denied.json(),{denied:true})
})

test('missing binding among existing tables can look like an unpaired caller',async t=>{
 const {db,rpc,owner,tables}=fresh(t)
 assert.equal((await owner('refresh')).status,200)
 db.exec('DROP TABLE binding')
 assert.ok(tables().includes('device'))
 const r=await rpc('tools/call','demo',{name:'c14_identity_status'})
 assert.equal(r.status,403)
 assert.deepEqual(await r.json(),{denied:true})
 assert.ok(!tables().includes('binding'))
})

test('bound owner with missing device gets distinct HTTP and MCP outcomes',async t=>{
 const {db,rpc,owner,device,tables}=fresh(t)
 assert.equal((await owner('refresh')).status,200)
 const digest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('demo'))).toString('hex')
 db.prepare('INSERT INTO binding VALUES(1,?)').run(digest)
 db.exec('DROP TABLE device')
 assert.equal((await device('status')).status,403)
 const call=name=>rpc('tools/call','demo',{name,arguments:{}})
 const identity=await call('c14_identity_status')
 assert.equal(identity.status,200)
 assert.deepEqual(JSON.parse((await identity.json()).result.content[0].text),{matched:true})
 const read=await call('c14_read')
 assert.equal(read.status,200)
 assert.equal((await read.json()).result.isError,true)
 const sub=await rpc('events/subscribe','demo',{name:'bridge.c14.message',
   delivery:{mode:'webhook',url:'https://offline.chatgpt.com/callback',secret:'whsec_'+Buffer.alloc(32).toString('base64')}})
 assert.equal(sub.status,200)
 assert.deepEqual((await sub.json()).error,{code:-32601,message:'Unavailable'})
 assert.ok(!tables().includes('device'))
 assert.equal(db.prepare('SELECT COUNT(*) n FROM watch14').get().n,0)
})

test('present but unreadable binding returns HTTP 503 and unavailable flag',async t=>{
 const {db,rpc}=fresh(t)
 db.exec('CREATE TABLE binding(slot INTEGER PRIMARY KEY)')
 const r=await rpc('tools/call','demo',{name:'c14_identity_status'})
 assert.equal(r.status,503)
 assert.deepEqual(await r.json(),{unavailable:true})
})
