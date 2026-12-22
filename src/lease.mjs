import {existsSync,readFileSync,unlinkSync,writeFileSync,openSync,closeSync,fstatSync,lstatSync,fsyncSync} from 'node:fs'
import {createHash} from 'node:crypto'
const hash=v=>createHash('sha256').update(v).digest('hex')
export function release(file,config,pid=process.pid){
 if(!existsSync(file))return
 const record=JSON.parse(readFileSync(file,'utf8'))
 if(record.pid!==pid)throw Error('foreign_owner')
 if(existsSync(config)){
   if(hash(readFileSync(config))!==record.hash)throw Error('changed_config')
   unlinkSync(config)
 }
 unlinkSync(file)
}
export function acquire(file,config,body,write=writeFileSync,{stat=fstatSync,sync=fsyncSync}={}){
 if(existsSync(file)){
   const {pid}=JSON.parse(readFileSync(file,'utf8'))
   if(!Number.isSafeInteger(pid)||pid<1)throw Error('bad_owner')
   try{process.kill(pid,0);throw Error('active')}catch(e){if(e.code!=='ESRCH')throw e}
   release(file,config,pid)
 }
 if(existsSync(config))throw Error('existing_config')
 const owned=[]
 function create(path,data){
   const entry={path,data:Buffer.from(data)}
   const fd=openSync(path,'wx',0o600)
   try{
     owned.push(entry)
     const identify=()=>{
       const {dev,ino}=stat(fd,{bigint:true})
       entry.dev=dev
       entry.ino=ino
     }
     try{identify()}
     catch(e){
       // Retry only to establish identity for rollback, never to resume writing.
       identify()
       throw e
     }
     write(fd,data)
     sync(fd)
   }finally{closeSync(fd)}
 }
 try{
   create(file,JSON.stringify({pid:process.pid,hash:hash(body)}))
   create(config,body)
 }catch(error){
   let failed=false
   for(const {path,dev,ino,data} of owned.reverse()){
     try{
       const info=lstatSync(path,{bigint:true})
       if(!ino||info.dev!==dev||info.ino!==ino||!info.isFile()||info.size>BigInt(data.length)||
         !readFileSync(path).equals(data.subarray(0,Number(info.size))))throw Error('changed')
       unlinkSync(path)
     }catch(e){if(e.code!=='ENOENT')failed=true}
   }
   if(failed)throw Error('rollback_failed',{cause:error})
   throw error
 }
}
