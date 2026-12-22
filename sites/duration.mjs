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

bad=false
let now=Date.now()
Date.now=()=>now
await device('close')
for(const minutes of [30,480,1440]){
 const pair=await device('pair')
 const res=await send('owner',{op:'approve',minutes,fp:pair.fp},'a')
 assert.equal(res.until,now+minutes*60000)
 let expiry=Date.parse((await rpc('events/subscribe')).result.refreshBefore)
 assert.equal(expiry,now+(minutes===30?240000:3600000))
 let count=0
 while(expiry<res.until){
   now=expiry-30000
   const x=await rpc('events/subscribe')
   const next=Date.parse(x.result.refreshBefore)
   assert.ok(next>expiry&&next<=res.until)
   const info=await device('status')
   assert.equal(info.renewals,++count)
   assert.equal(info.priorEnd,expiry)
   assert.equal(info.until,res.until)
   expiry=next
 }
 now=res.until
 assert.equal((await device('status')).status,403)
 assert.ok((await rpc('events/subscribe')).error)
 assert.equal((await device('submit')).status,403)
 console.log(minutes,'minutes simulated, renewals',count,'expiry enforced')
}
await device('pair')
await send('owner',approve,'a')
params.ttlMs=90000
assert.equal(Date.parse((await rpc('events/subscribe')).result.refreshBefore),now+90000)
bad=true
now+=1000
assert.ok((await rpc('events/subscribe')).error)
assert.equal((await device('status')).renewals,0)
bad=false
let unblock,started
const start=new Promise(r=>started=r)
const previous=fetch
globalThis.fetch=async(...args)=>{started();await new Promise(r=>unblock=r);return previous(...args)}
const late=rpc('events/subscribe')
await start
assert.ok((await rpc('events/unsubscribe')).result)
unblock()
assert.ok((await late).error)
assert.equal((await device('status')).active,false)
console.log('PASS shorter TTL, challenge failure and cancellation during renewal')
db.close()
