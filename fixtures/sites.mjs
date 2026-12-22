// Full Worker + device protocol, with in-memory SQLite and no network transport.
import {DatabaseSync} from 'node:sqlite'
import {randomBytes} from 'node:crypto'
import {createWorker} from '../sites/worker.mjs'
import {device} from '../sites/device.mjs'
import assert from 'node:assert/strict'

export async function offlineSites(fault={}){
 const db=new DatabaseSync(':memory:')
 const origin='https://offline.chatgpt.site'
 const events=[]
 function prepare(q,args=[]){
   return {bind:(...a)=>prepare(q,a),first:()=>db.prepare(q).get(...args),
     run:()=>({meta:db.prepare(q).run(...args)})}
 }
 const env={BRIDGE_VAULT:randomBytes(32).toString('hex'),DB:{prepare,batch(list){
   db.exec('BEGIN')
   try{const r=list.map(x=>x.run());db.exec('COMMIT');return r}
   catch(e){db.exec('ROLLBACK');throw e}
 }}}
 const worker=createWorker(async(url,opts)=>{
   const body=JSON.parse(opts.body)
   if(body.challenge){
     await fault.challenge?.()
     return Response.json({challenge:body.challenge})
   }
   events.push(body.data.messageId)
   return new Response(null,{status:fault.code??202})
 })
 const call=(path,body)=>worker.fetch(new Request(origin+path,{method:'POST',
   headers:{origin,'x-bridge':'14','oai-authenticated-user-id':'demo'},body:JSON.stringify(body)}),env).then(r=>r.json())
 const rpc=(method,params)=>call('/mcp',{id:1,jsonrpc:'2.0',method,params})
 const pairDevice=async()=>{
   const d=device({url:origin,key:randomBytes(32).toString('hex'),token:'fixture'},async(url,args)=>{
     const {op}=JSON.parse(args.body)
     if(op==='forget')await fault.beforeForget?.()
     const r=await worker.fetch(new Request(url,args),env)
     if(op==='forget')await fault.afterForget?.()
     if(op==='receipt')await fault.afterReceipt?.()
     if(op==='submit'&&fault.lost)throw Error('unknown')
     return r
   })
   const {fp}=await d.pair()
   assert.equal((await call('/owner',{op:'approve',fp})).active,true)
   return d
 }
 const d=await pairDevice()
 fault.afterPair?.(db)
 const params={name:'bridge.c14.message',arguments:{},
   delivery:{mode:'webhook',url:'https://events.chatgpt.com/offline',secret:'whsec_'+randomBytes(32).toString('base64')}}
 const subscribe=()=>rpc('events/subscribe',params)
 const unsubscribe=()=>rpc('events/unsubscribe',params)
 if(!fault.unsubscribed)assert.ok((await subscribe()).result?.id)
 let marker=null
 const journal={read:()=>marker,write(id){assert.equal(marker,null);marker=id},remove(){marker=null}}
 async function tool(name,args){
   const r=await rpc('tools/call',{name:'c14_'+name,arguments:args})
   assert.equal(r.result?.isError,false)
   return JSON.parse(r.result.content[0].text)
 }
 return {device:d,pairDevice,journal,events,subscribe,unsubscribe,close:()=>db.close(),async answer(text){
   const id=events.at(-1)
   const msg=await tool('read',{messageId:id})
   assert.equal(id,msg.id)
   assert.equal((await tool('reply',{id,answer:text})).accepted,true)
   return msg.text
 }}
}
