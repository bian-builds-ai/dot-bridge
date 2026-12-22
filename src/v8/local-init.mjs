import {mkdirSync,openSync,fstatSync,writeFileSync,fsyncSync,closeSync,
  lstatSync,readdirSync,rmdirSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'

// An exclusive directory prevents two initializers from publishing into one instance.
// Only unlink recorded files whose identity still matches. Never traverse the directory.
export function initialize(dir,build){
  const owned=[]
  mkdirSync(dir,{mode:0o700})
  const stat=path=>lstatSync(path,{bigint:true})
  const root=stat(dir)
  function same(path,original){
    const current=stat(path)
    return original.ino!==0n&&current.ino===original.ino&&current.dev===original.dev
  }
  function create(name,data){
    if(!['.initializing','synthetic.key','synthetic.dpapi','settings.json','queue.sqlite'].includes(name))throw Error('invalid_name')
    const path=join(dir,name)
    const fd=openSync(path,'wx',0o600)
    try{
      owned.push({path,id:fstatSync(fd,{bigint:true})})
      writeFileSync(fd,data)
      fsyncSync(fd)
    }finally{closeSync(fd)}
  }
  function remove({path,id}){
    if(!same(dir,root)||!same(path,id))throw Error('changed_instance')
    unlinkSync(path)
  }
  try{
    create('.initializing','pending')
    build(create)
    remove(owned[0])
  }catch(error){
    try{
      for(const file of owned.slice(1).reverse())remove(file)
      if(!same(dir,root))throw Error('changed_instance')
      if(owned.length){
        const remaining=readdirSync(dir)
        if(remaining.length!==1||remaining[0]!=='.initializing')throw Error('unexpected_files')
        remove(owned[0])
      }
      if(!same(dir,root))throw Error('changed_instance')
      rmdirSync(dir)
    }catch{throw Error('partial_instance',{cause:error})}
    throw error
  }
}
