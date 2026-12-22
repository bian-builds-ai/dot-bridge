import {createHash,randomUUID} from 'node:crypto'
import {lstatSync,readFileSync,writeFileSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'

function marker(file){
 try{
   const s=lstatSync(file,{bigint:true})
   if(!s.isFile()||s.nlink!==1n||s.size>256n)throw Error('storage')
   const id=createHash('sha256').update([s.dev,s.ino,s.ctimeNs,s.mtimeNs].join(':')).update(readFileSync(file)).digest('hex')
   return {id,at:Number(s.mtimeMs)}
 }catch(e){if(e.code!=='ENOENT')throw e}
}
export function present(file){
 try{lstatSync(file);return true}catch(e){if(e.code==='ENOENT')return false;throw e}
}
function save(dir,name){
 const file=join(dir,name)
 writeFileSync(file,randomUUID(),{flag:'wx',flush:true,mode:0o600})
 return marker(file).id
}
// Write ahead so even a crash or a full disk during shutdown leaves a guard.
export function arm(dir){
 const id=save(dir,'L-hold-cleanup')
 return view=>{
   if(view.stopReason==='rollback_failed')save(dir,'L-hold-rollback_failed')
   if(view.stopReason==='review'&&!present(join(dir,'L-uncertain')))save(dir,'L-hold-review')
   if(view.issues?.includes('cleanup')||view.stopReason==='cleanup')return
   const file=join(dir,'L-hold-cleanup')
   if(marker(file)?.id!==id)throw Error('storage')
   unlinkSync(file)
 }
}
export function ticket(dir,kind){
 if(!['review','cleanup','rollback_failed'].includes(kind))return
 const name=kind==='review'&&present(join(dir,'L-uncertain'))?'L-uncertain':'L-hold-'+kind
 const m=marker(join(dir,name))
 if(m)return {...m,kind,name}
}
export function resolveTicket(dir,view,action,id){
 if(!view.finished||!view.ticket||view.ticket.id!==id)return false
 const t=ticket(dir,view.local)
 if(!t||t.id!==id||t.name!==view.ticket.name)return false
 if(t.kind==='review'?!['received','abandon'].includes(action):action!=='inspected')return false
 // Local acknowledgement only. Never query, enqueue, send or remove journal entries.
 unlinkSync(join(dir,t.name))
 return true
}
