import {device} from './device.mjs'
import {controller} from './controller.mjs'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const html=readFileSync(new URL('./panel.html',import.meta.url),'utf8')
const ids=[...html.matchAll(/ id="([^"]+)"/g)].map(m=>m[1])
assert.equal(ids.length,new Set(ids).size)
new Function(html.split('<script nonce="NONCE">')[1].split('</script>')[0])
let lose=true,pendingId=null,answer=null,sends=0,marker=null,cleared=false
const log={write(id){assert.equal(marker,null);marker=id},read:()=>marker,remove(){marker=null}}
const d=device({url:'https://fixture.chatgpt.site',key:'1'.repeat(64),token:'fixture'},async(url,args)=>{
 assert.equal(args.redirect,'error')
 const {op,id,confirmed}=JSON.parse(args.body)
 const ok=data=>Response.json(data)
 if(op==='status')return ok({paired:true,active:true,until:Date.now()+60000,expiry:Date.now()+55000,pendingId})
 if(op==='submit'){pendingId=id;sends++;if(lose)throw Error('lost ACK');return ok({id,submittedAt:10,callbackAt:11})}
 if(op==='query'&&id===pendingId)return ok({id,state:answer?'complete':'pending',answer})
 if(op==='forget'&&confirmed&&id===pendingId&&answer){pendingId=null;return ok({id,state:'erased'})}
 if(op==='receipt')return ok({id,state:'unknown'})
 if(op==='close')return ok({state:'closed'})
 throw Error('invalid')
})
const restart=()=>controller(d,log,()=>{cleared=true})
let act=restart()
const phase=async(op,want,id)=>assert.equal((await act({op,id,text:'test'})).phase,want)
await phase('pause','ready')
await phase('send','locked')
await phase('resume','ready')
await phase('send','offline')
assert.equal(marker,pendingId)
act=restart()
await phase('send','locked')
await phase('close','locked')
await phase('status','pending')
await phase('confirm','locked',pendingId)
answer='Reply'
await phase('status','complete')
await phase('confirm','locked','wrong')
await phase('confirm','ready',pendingId)
assert.equal(marker,null)
assert.equal(sends,1)
lose=false
answer=null
await phase('send','pending')
await phase('poll','locked','wrong')
await phase('poll','pending',pendingId)
answer='second'
await phase('poll','complete',pendingId)
await phase('confirm','ready',pendingId)
assert.equal(sends,2)
marker='00000000-1111-4111-8111-000000000000'
await phase('status','review')
await phase('send','locked')
marker=null
await phase('close','closed')
assert.ok(cleared)
console.log('PASS pause, lost ACK, restart, stale confirmation, no resend, review and close')
