import {DatabaseSync} from 'node:sqlite'
import {strict as assert} from 'node:assert'
import worker from './worker.mjs'
const db=new DatabaseSync(':memory:')
function stmt(s,args=[]){return {bind:(...v)=>stmt(s,v),first:()=>db.prepare(s).get(...args),run:()=>({meta:db.prepare(s).run(...args)})}}
const env={BRIDGE_VAULT:'f'.repeat(64),DB:{prepare:stmt,batch:list=>list.map(x=>x.run())}}
const origin='https://example.invalid'

const k='1'.repeat(64),id=crypto.randomUUID(),text='C10-f01234567890',answer='ACK-'+text
async function send(path,data,user,key=k,site=origin){
 const headers=path==='device'?{'x-bridge-key':key}:{origin:site,'x-bridge':'14'}
 if(user)headers['oai-authenticated-user-id']=user
 const r=await worker.fetch(new Request(origin+'/'+path,{method:'POST',headers,body:JSON.stringify(data)}),env)
 return {status:r.status,...await r.json()}
}
const device=(op,extra={},key)=>send('device',{op,id,text,...extra},null,key)
const tool=(name,args={},user='a')=>send('mcp',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'c14_'+name,arguments:args}},user)
const {fp}=await device('pair')
assert.ok(fp)
assert.equal((await device('submit')).status,403)
const approve={op:'approve',fp}
assert.equal((await send('owner',approve,null)).status,403)
assert.equal((await send('owner',approve,'a',k,'https://wrong.invalid')).status,403)
assert.equal((await send('owner',{...approve,fp:'wrong'},'a')).status,403)
assert.ok((await send('owner',approve,'a')).active)
assert.equal((await send('owner',approve,'a')).status,403)

const params={name:'bridge.c14.message',arguments:{},delivery:{mode:'webhook',url:'https://events.chatgpt.com/offline',secret:'whsec_'+btoa('x'.repeat(32))}}
const rpc=(method)=>send('mcp',{jsonrpc:'2.0',id:1,method,params},'a')
let deliveries=0,bad=true
globalThis.fetch=async(url,opts)=>{
 const x=JSON.parse(opts.body)
 if(!x.challenge)deliveries++
 return Response.json({challenge:bad?'wrong':x.challenge})
}
assert.ok((await rpc('events/subscribe')).error)
bad=false
const r=await rpc('events/subscribe')
assert.ok(r.result?.id)
assert.equal((await rpc('events/subscribe')).result.id,r.result.id)
for(let i=0;i<2;i++){
 const id=crypto.randomUUID(),text='给月亮取个名字',answer='月团子'
 assert.equal((await device('submit',{id,text})).ack,'ok')
 assert.equal((await device('submit',{id,text})).state,'existing')
 assert.equal((await tool('read',{messageId:id},'b')).status,403)
 assert.equal((await tool('reply',{id,answer})).result.isError,true)
 assert.equal(JSON.parse((await tool('read',{messageId:id})).result.content[0].text).text,text)
 assert.equal((await tool('reply',{id,answer})).result.isError,false)
 assert.equal((await device('query',{id})).answer,answer)
 assert.equal((await device('forget',{id,confirmed:true})).state,'erased')
 assert.equal((await device('submit',{id,text})).status,409)
}
assert.equal(deliveries,2)
assert.ok((await rpc('events/unsubscribe')).result)
assert.equal((await device('status')).active,false)
db.close()
console.log('PASS C14 handshake mismatch, renewal, two deliveries, owner, ordering, reply, duplicate suppression, unsubscribe')
