import {QueuedBridge} from './queued-bridge.mjs'
import {Adapter} from './adapter.mjs'
import {allowed} from './text-policy.mjs'
import {queueDefaults,queueOptions} from './config.mjs'

// Keep a hard bound from the oldest arrival. Never wait extra for a backlog.
export function policy(rows,now,{maxBatch,maxWaitMs,maxText=500}=queueDefaults){
 const a=rows[0].queued
 let last=a,len=0,n=0
 for(const row of rows){
   if(row.queued-a>=30000||row.queued-last>12000||n===maxBatch||
      len+row.body.length+(n?1:0)>maxText)break
   last=row.queued
   len+=row.body.length+(n?1:0)
   n++
 }
 const tail=rows[n-1].body.trim()
 const quiet=/[。！？!?]$/u.test(tail)?350:
   /[，、：,:…]$|(?:但是|因为|所以|如果|还有|比如|我想|然后|就是|关于|其实)$/u.test(tail)?2500:
   tail.length<=5?2000:1250
 const release=Math.min(a+maxWaitMs,last+quiet)
 return {n,delay:n===maxBatch||n<rows.length?0:Math.max(0,release-now)}
}
class Queue extends QueuedBridge{
 freeze(){
   const head=this.next()
   if(!head||this.members(head.id).length)return super.freeze()
   const rows=this.db.prepare("SELECT * FROM jobs WHERE phase='queued' ORDER BY seq").all()
   const {n,delay}=policy(rows,Date.now(),this.options)
   if(delay)return {delay}
   this.db.exec('BEGIN IMMEDIATE')
   try{
     for(const part of rows.slice(0,n)){
       this.db.prepare('INSERT INTO batches VALUES(?,?)').run(part.id,head.id)
       if(part.id!==head.id)this.db.prepare("UPDATE jobs SET phase='joined' WHERE id=?").run(part.id)
     }
     this.db.exec('COMMIT')
     return head
   }finally{if(this.db.isTransaction)this.db.exec('ROLLBACK')}
 }
}
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const retryable=new Set(['transient','busy','disconnected','not_active'])
function synchronous(value){
  if(typeof value?.then==='function'){
    Promise.resolve(value).catch(()=>{})
    throw Error('async_hook')
  }
  return value
}
export function createEngine(settings){return new CoreEngine(settings)}
export class CoreEngine{
 constructor({binding,protocol,call,notify=()=>{},options={},maxText=500,requestTimeoutMs=240000,includeBatch=false,acknowledgeDelivery}){
   if(typeof includeBatch!=='boolean')throw Error('invalid_driver')
   this.includeBatch=includeBatch
   if(!Number.isSafeInteger(requestTimeoutMs)||requestTimeoutMs<1||requestTimeoutMs>240000)throw Error('invalid_timeout')
   this.requestTimeoutMs=requestTimeoutMs
   this.confirmationDue=new Set()
   this.receipts=new Map()
   this.acknowledgeDelivery=acknowledgeDelivery
   this.notificationErrors=0
   this.pendingNotifications=0
   if(!binding||!protocol||binding.adapter!==protocol.name||
      [binding.adapter,binding.account,binding.peer].some(x=>typeof x!=='string'||!x.trim())||
      binding.account===binding.peer)throw Error('wrong_binding')
   if([protocol.decode,protocol.send,call,notify].some(f=>typeof f!=='function'))throw Error('invalid_driver')
   if(call.requiresBatch===true&&!includeBatch)throw Error('batch_required')
   if((call.requiresBatch===true||acknowledgeDelivery!==undefined)&&typeof acknowledgeDelivery!=='function')throw Error('delivery_required')
   if(!Number.isSafeInteger(maxText)||maxText<1||maxText>500)throw Error('invalid_limit')
   this.cleanupTimeoutMs=call.cleanupTimeoutMs??3000
   if(!Number.isSafeInteger(this.cleanupTimeoutMs)||this.cleanupTimeoutMs<1||this.cleanupTimeoutMs>18000)throw Error('invalid_timeout')
   const limits=queueOptions(options)
   this.b=new Queue(':memory:',binding)
   this.b.options=Object.freeze({...limits,maxText})
   this.protocol=protocol
   this.deadlines=new Map()
   this.call=call
   this.notify=(...args)=>{
     try{
       const result=notify(...args)
       if(typeof result?.then!=='function')return
       this.pendingNotifications++
       Promise.resolve(result).then(
         ()=>{this.pendingNotifications--},
         ()=>{this.pendingNotifications--;this.notificationErrors++}
       )
     }
     catch{this.notificationErrors++}
   }
   this.accepted=this.sent=this.done=this.filtered=0
   this.closed=this.paused=false
   // Retain only internal UUIDs across local finalization, until matching erasure.
   this.pending=new Map()
   this.seen=new Map()
   this.cleanupDue=new Map()
   this.cleaning=new Set()
   this.retries=0
   this.nextAt=0
   const adapter=new Adapter(this.b,{
     name:protocol.name,
     send:(row,bound)=>{
       this.check()
       return protocol.send(Object.freeze({id:row.id,peer:bound.peer,source:row.source,answer:row.answer}),bound)
     }
   },45000)
   this.channel={
     check:id=>{
       this.check()
       this.remaining(id)
     },
     validateReply:text=>{
       if(!allowed(text,300))throw Error('blocked')
       synchronous(protocol.validateReply?.(text))
     },
     flush:()=>{this.check();return adapter.flush()}
   }
 }
 get connected(){
   const connected=this.protocol.connected
   return connected===undefined||connected===true
 }
 check(){
   if(this.closed||this.paused||!this.connected)throw Error('hold')
 }
 receive(raw){
   if(this.closed||this.confirmationDue.size||this.paused||!this.connected||this.accepted-this.done>=this.b.options.capacity||this.cleanupDue.size>=4)return false
   let e
   try{e=synchronous(this.protocol.decode(raw,this.b.binding))}catch{return false}
   if(!e||this.seen.has(e.source))return false
   if(!allowed(e.text,this.b.options.maxText)){
     this.filtered++;return false
   }
   const now=Date.now()
   const expiry=e.expiresAt===undefined?now+240000:e.expiresAt
   if(!Number.isSafeInteger(expiry)||expiry<=now||this.b.accept(e)!=='queued')return false
   const {id}=this.b.db.prepare('SELECT id FROM jobs WHERE source=?').get(e.source)
   const wall=Math.min(expiry,now+240000)
   this.deadlines.set(id,{wall,end:performance.now()+(wall-now)})
   this.seen.set(e.source,now)
   if(this.seen.size>2048)this.seen.delete(this.seen.keys().next().value)
   this.accepted++
   this.notify()
   return true
 }
 remaining(id){
   const deadline=this.deadlines.get(id)
   const ms=deadline&&Math.min(deadline.wall-Date.now(),deadline.end-performance.now())
   if(!(ms>0))throw Error('expired')
   return ms
 }
 budget(id){
   return Math.min(this.remaining(id),...this.b.members(id).map(p=>this.remaining(p.id)))
 }
 async invoke(req){
   const cleanup=req.op==='forget'
   const budget=cleanup?this.cleanupTimeoutMs:this.budget(req.id)
   const limit=Math.min(budget,this.requestTimeoutMs)
   const controller=new AbortController()
   if(!cleanup)this.active=controller
   const {signal}=controller
   const canceled=new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
   const timeout=()=>Error(!cleanup&&limit===budget?'expired':'request_timeout')
   const end=performance.now()+limit
   const timer=setTimeout(()=>controller.abort(timeout()),Math.ceil(limit))
   try{
     const request=Promise.resolve().then(()=>{
       signal.throwIfAborted()
       if(!cleanup){this.check();this.budget(req.id)}
       if(req.op==='submit'){
         const rows=this.b.members(req.id)
         if(!this.pending.has(req.id))this.pending.set(req.id,Object.freeze(rows.map(p=>p.id)))
         if(this.includeBatch){
           const parts=rows.map(({id,source})=>Object.freeze({id,source}))
           const expiresAt=Math.min(...rows.map(p=>this.deadlines.get(p.id).wall))
           const {adapter,account,peer}=this.b.binding
           return this.call(Object.freeze(req),signal,Object.freeze({
             binding:Object.freeze({adapter,account,peer}),parts:Object.freeze(parts),expiresAt
           }))
         }
       }
       return this.call(Object.freeze(req),signal)
     })
     const result=await Promise.race([request,canceled])
     if(performance.now()>=end)throw timeout()
     if(!cleanup)this.budget(req.id)
     if(result?.id!==req.id)throw Error('unmatched')
     return result
   }finally{
     clearTimeout(timer)
     if(!cleanup)this.active=null
   }
 }
 async erase(id){
   try{
     const result=await this.invoke({op:'forget',id})
     if(result.state==='erased'){
       this.pending.delete(id)
       this.cleanupDue.delete(id)
       return
     }
   }catch(error){
     if(retryable.has(error?.message)){
       this.cleanupDue.set(id,performance.now()+15000)
       return
     }
   }
   // A mismatched receipt or permanent error needs review, never blind retries.
   this.cleanupDue.set(id,Infinity)
   this.closed=true
 }
 scheduleErase(id){
   const task=this.erase(id)
   this.cleaning.add(task)
   task.finally(()=>this.cleaning.delete(task))
 }
 maintain(){
   if(this.closed||this.cleaning.size)return
   for(const [id,due] of this.cleanupDue){
     if(performance.now()<due)continue
     this.scheduleErase(id)
     break
   }
 }
 confirm(id){
   if(this.confirming)return false
   this.confirming=true
   try{
     if(this.acknowledgeDelivery&&this.receipts.has(id)){
       const proof=synchronous(this.acknowledgeDelivery({id,binding:this.b.binding,receipt:this.receipts.get(id)}))
       if(proof?.id!==id||proof.state!=='confirmed')return false
       this.receipts.delete(id)
     }
     synchronous(this.protocol.confirmed?.(id))
     this.confirmationDue.delete(id)
     this.scheduleErase(id)
     return true
   }catch{return false}
   finally{this.confirming=false}
 }
 retryConfirmation(id){
   return !this.closed&&!this.running&&this.confirmationDue.has(id)&&this.confirm(id)
 }
 finalize(){
   const db=this.b.db
   const delivered=db.prepare("SELECT i.*,d.confirmed,d.remote FROM inbox i JOIN delivery d USING(id) WHERE d.state='confirmed' ORDER BY d.rowid").all()
   for(const r of delivered){
     const parts=this.b.members(r.id)
     if(!parts.length)throw Error('untracked_job')
     db.exec('BEGIN')
     try{
       db.prepare('DELETE FROM delivery WHERE id=?').run(r.id)
       db.prepare('DELETE FROM inbox WHERE id=?').run(r.id)
       db.prepare('DELETE FROM batches WHERE head=?').run(r.id)
       for(const p of parts)db.prepare('DELETE FROM jobs WHERE id=?').run(p.id)
       db.exec('COMMIT')
     }finally{if(db.isTransaction)db.exec('ROLLBACK')}
     // External effects happen only after the local batch is committed.
     for(const p of parts)this.deadlines.delete(p.id)
     this.done+=parts.length
     this.sent++
     this.confirmationDue.add(r.id)
     if(this.acknowledgeDelivery)this.receipts.set(r.id,r.remote)
     this.confirm(r.id)
     this.notify({size:parts.length,local:parts[0].started-parts[0].queued,
       read:r.opened-r.sent,write:r.replied-r.opened,total:r.confirmed-parts[0].queued})
   }
 }
 async tick(){
   if(this.running||this.closed||this.confirmationDue.size||this.paused||!this.connected)return
   if(this.call.serialCleanup&&this.cleaning.size)return
   this.running=true
   let fatal=false
   try{
     const head=this.b.next()
     if(head)this.budget(head.id)
     if(performance.now()<this.nextAt)return
     const state=await this.b.step(async req=>{
       this.check()
       if(req.op==='submit'&&!allowed(req.text,500))throw Error('blocked')
       return this.invoke(req)
     },this.channel)
     this.retries=0
     this.nextAt=performance.now()+(state==='waiting'?750:0)
   }catch(e){
     if(e?.message==='hold')return
     if(retryable.has(e?.message)&&++this.retries<=36){
       this.nextAt=performance.now()+Math.min(6000,400*2**this.retries)
       this.notify()
       return
     }
     fatal=this.closed=true
     throw e
   }finally{
     try{this.finalize()}
     catch(error){
       this.finalizeFailed=this.closed=true
       if(!fatal)throw error
     }finally{this.running=false}
   }
 }
 stop(){
   if(!this.stopping){
     this.closed=true
     this.stopping=Promise.resolve().then(()=>this.finishStop())
     this.active?.abort(Error('hold'))
   }
   return this.stopping
 }
 async finishStop(){
   while(this.running)await wait(10)
   await Promise.allSettled(this.cleaning)
   // Never infer platform delivery from responder completion.
   const uncertain=this.b.db.prepare("SELECT id FROM delivery WHERE state IN ('sending','unknown')").all()
   const unfinishedIds=this.b.db.prepare('SELECT id FROM jobs ORDER BY seq').all().map(row=>row.id)
   const unfinishedInputs=unfinishedIds.length
   const submitted=new Set()
   const pendingBatches=Array.from(this.pending,([requestId,inputIds])=>{
     for(const id of inputIds)submitted.add(id)
     return Object.freeze({requestId,inputIds})
   })
   const unsentIds=unfinishedIds.filter(id=>!submitted.has(id))
   const requiresReview=!!(unfinishedInputs||uncertain.length||this.pending.size||
     this.cleanupDue.size||this.confirmationDue.size||this.finalizeFailed)
   this.b.close()
   this.receipts.clear()
   this.stopReport=Object.freeze({
     closed:true,requiresReview,unfinishedInputs,pendingRequests:this.pending.size,
     unfinishedIds:Object.freeze(unfinishedIds),unsentIds:Object.freeze(unsentIds),
     pendingIds:Object.freeze([...this.pending.keys()]),pendingBatches:Object.freeze(pendingBatches),
     confirmationIds:Object.freeze([...this.confirmationDue]),
     uncertainDeliveries:uncertain.length,uncertainIds:Object.freeze(uncertain.map(r=>r.id)),
     cleanupDue:this.cleanupDue.size,notificationErrors:this.notificationErrors,
     pendingNotifications:this.pendingNotifications,
     finalizeFailed:!!this.finalizeFailed
   })
   return !requiresReview
 }
}
