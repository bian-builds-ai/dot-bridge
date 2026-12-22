import {createEngine} from '../src/core.mjs'
import {journal,restore} from './device.mjs'

// One device, one trusted adapter, one private route. Only an exact
// remote erasure proof may retire a leftover marker after restart.
export async function createSitesEngine({binding,protocol,options,notify},fixture){
 if(arguments.length>1&&(!fixture?.device||!fixture?.journal))throw Error('invalid_fixture')
 if(!fixture&&(process.platform!=='win32'||!process.env.LOCALAPPDATA))throw Error('windows_required')
 const d=fixture?fixture.device:restore()
 const log=fixture?fixture.journal:journal
 const marker=log.read()
 const status=await d.status()
 if(status.pendingId)throw Error('review_required')
 if(marker){
   if(!await d.erased(marker,true)||log.read()!==marker)throw Error('review_required')
   log.remove()
 }
 if(!status.active)throw Error('not_active')
 let current=null
 const check=id=>{
   if(!current||current.id!==id||log.read()!==id)throw Error('review_required')
 }
 async function call({op,id,text},signal){
   signal.throwIfAborted()
   if(op==='submit'){
     if(current)throw Error('review_required')
     if(log.read())throw Error('review_required')
     const receipt=await d.send(text,x=>{
       signal.throwIfAborted()
       if(id!==x)throw Error('unmatched')
       log.write(id)
     },id,signal)
     const {callbackStatus:ack,submittedAt:sent}=receipt
     if(receipt.id!==id||receipt.ack!=='ok'||!Number.isInteger(ack)||ack<200||ack>=300||
        !Number.isSafeInteger(sent)||log.read()!==id)throw Error('review_required')
     current={id,ack,sent,confirmed:false}
     return {id,state:'pending'}
   }
   check(id)
   if(op==='query'){
     const r=await d.query(id,true)
     signal.throwIfAborted()
     check(id)
     if(r.id!==id)throw Error('unmatched')
     if(['pending','opened'].includes(r.state))return {id,state:'pending'}
     if(r.state!=='complete')throw Error('review_required')
     return {id,state:'complete',ack:current.ack,sent:current.sent,
       opened:r.openedAt,replied:r.repliedAt,answer:r.answer}
   }
   if(op!=='forget'||!current.confirmed)throw Error('review_required')
   try{await d.confirm(id,true)}
   catch(error){
     signal.throwIfAborted()
     if(!await d.erased(id,true))throw error
   }
   signal.throwIfAborted()
   check(id)
   log.remove()
   current=null
   return {id,state:'erased'}
 }
 // Device timeout is 15 s. Bound the wait, including a possible read-only receipt lookup.
 call.cleanupTimeoutMs=18000
 call.serialCleanup=true
 return createEngine({binding,protocol,options,notify,maxText:180,call,
   acknowledgeDelivery({id,receipt}){
     check(id)
     if(typeof receipt!=='string'||!receipt.trim())throw Error('review_required')
     current.confirmed=true
     return {id,state:'confirmed'}
   }})
}
