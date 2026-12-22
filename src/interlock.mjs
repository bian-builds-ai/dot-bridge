import {readdirSync} from 'node:fs'
import {Journal} from './journal.mjs'
import {present,ticket} from './recovery.mjs'

// Only inspect a stopped session. A running send normally owns both markers.
export function panelView(current,dir,blocked,config){
 let local,pending,resources=false
 if(current.finished){
   try{
     const files=readdirSync(dir)
     resources=files.includes('L-lease.json')||!!(config&&present(config))
     if(files.includes('L-hold-rollback_failed')||current.stopReason==='rollback_failed')local='rollback_failed'
     else if(files.includes('L-uncertain')||files.includes('L-hold-review')||current.stopReason==='review'||current.state==='review')local='review'
     else if(resources||files.includes('L-hold-cleanup')||current.issues?.includes('cleanup')||current.state==='cleanup'||current.stopReason==='cleanup')local='cleanup'
     else if(files.some(f=>f.startsWith('L-hold-')))local='storage'
     else if(files.some(f=>f.startsWith('L-turn-'))||current.state==='orphan'||current.issues?.includes('orphan'))local='orphan'
     if(!blocked&&!resources)pending=ticket(dir,local)
   }catch{local='storage'}
 }
 const lock=blocked||local
 if(!lock)return current
 return {...current,locked:true,lock,local,resources,ticket:pending,canRecheck:!blocked&&local==='orphan',
   state:blocked||(['idle','checking','stopped','recheck'].includes(current.state)?local:current.state),
   cloud:blocked||current.cloud}
}

export async function recheckJournal(dir,call){
 const journal=new Journal(dir,call)
 await journal.reconcile()
 return !readdirSync(dir).some(f=>f.startsWith('L-turn-'))
}
