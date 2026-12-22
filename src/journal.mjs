import {readdirSync,writeFileSync,unlinkSync,readFileSync,existsSync} from 'node:fs'
import {join} from 'node:path'
const idPattern=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
export class Journal{
 constructor(dir,call){
   this.dir=dir
   this.call=call
   this.known=new Set(readdirSync(dir).filter(x=>x.startsWith('L-turn-')&&idPattern.test(x.slice(7))).map(x=>x.slice(7)))
 }
 path(id){
   if(!idPattern.test(id))throw Error('invalid_id')
   return join(this.dir,'L-turn-'+id)
 }
 record(id){
   if(this.known.has(id))return
   writeFileSync(this.path(id),'v1',{flag:'wx',flush:true})
   this.known.add(id)
 }
 remove(id){
   if(!this.known.has(id))return
   const p=this.path(id)
   if(!existsSync(p)||readFileSync(p,'utf8')!=='v1')throw Error('journal')
   unlinkSync(p);this.known.delete(id)
 }
 async send(req){
   if(req.op==='submit')this.record(req.id)
   const r=await this.call(req)
   if(r?.id!==req.id)throw Error('unmatched')
   if(req.op==='forget'&&r.state==='erased')this.remove(req.id)
   return r
 }
 async reconcile(){
   for(const id of [...this.known]){
     const s=await this.call({op:'query',id})
     if(s.id!==id)throw Error('invalid_id')
     if(s.state==='complete')await this.send({op:'forget',id})
     else if(s.state==='absent'||s.state==='erased')this.remove(id)
   }
   return this.known.size
 }
}
