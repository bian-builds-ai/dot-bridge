import {fork} from 'node:child_process'
import {EventEmitter} from 'node:events'
import {requireThat,exact} from './security.mjs'

// Private service side. At most one dispatch is in flight. No periodic idle scan.
export function agentHost({server,grant,config,notify}){
  const api=server.bridge(grant)
  let stopped=false,running,dirty=false,timer,previous
  async function pump(){
    do{
      dirty=false
      const state=server.agent(grant,'status')
      const summary=JSON.stringify([state.state,state.id,state.available,state.refreshBefore])
      if(summary!==previous){previous=summary;notify({type:'changed',state:state.state,available:state.available})}
      const h=state.head
      if(h?.phase==='queued'||h?.phase==='exhausted'){
        await server.dispatch(grant)
        dirty=true
      }else if(state.refreshBefore!=null){
        const due=Math.min(state.refreshBefore,state.reviewEnd??Infinity,h?.expires??Infinity,
          h?.phase==='backoff'?h.due:h?.phase==='leased'?h.leaseEnd:Infinity)
        timer=setTimeout(wake,Math.max(1,due-state.now))
        timer.unref?.()
      }
    }while(dirty&&!stopped)
  }
  function wake(){
    if(stopped)return
    clearTimeout(timer)
    dirty=true
    if(!running)running=Promise.resolve().then(pump).catch(()=>{
      stopped=true
      notify({type:'fault'})
    }).finally(()=>{running=null;if(dirty&&!stopped)wake()})
  }
  async function call(p){
    requireThat(!stopped,'stopped')
    switch(p?.op){
      case 'outcome':
        exact(p,['op','id'])
        return server.agent(grant,'outcome',p.id)
      case 'submit':{
        exact(p,['op','id','source','text'])
        const {id,source,text}=p
        requireThat(server.agent(grant,'status').state==='ready','not_active')
        const result=await api.call({op:'submit',id,text},undefined,{binding:config,parts:[{id,source}]})
        wake()
        return {state:result.state,id}
      }
      case 'status':case 'take':case 'confirm':{
        exact(p,p.op==='confirm'?['op','id','receipt']:['op'])
        const result=server.agent(grant,p.op,p.id,p.receipt)
        if(p.op!=='status')wake()
        return result
      }
      default:throw Error('denied')
    }
  }
  return {wake,call,async close(){stopped=true;clearTimeout(timer);await running}}
}

// The child's stdin (consent) and its private IPC pipe never become MCP routes.
export async function startLocalAgent(dir){
  const child=fork(new URL('../../v8-local.mjs',import.meta.url),['agent',dir],
    {stdio:['pipe','ignore','ignore','ipc'],windowsHide:true})
  const events=new EventEmitter(),pending=new Map()
  let serial=0,closed=false,closing
  const exit=new Promise(resolve=>child.once('close',resolve))
  function fail(){
    closed=true
    for(const item of pending.values())item.reject(Error('service_closed'))
    pending.clear()
  }
  child.on('error',fail)
  child.stdin.on('error',fail)
  child.on('disconnect',fail)
  child.on('close',fail)
  const ready=new Promise((resolve,reject)=>{
    pending.set(0,{resolve,reject})
    child.on('message',m=>{
      if(closed)return
      if(m.startupError){
        const error=Error('service_closed')
        error.code=m.startupError
        reject(error)
        return
      }
      if(m.type){events.emit(m.type,m);return}
      const item=pending.get(m.seq)
      if(!item)return
      pending.delete(m.seq)
      if(m.failed)item.reject(Error('agent_rejected'))
      else item.resolve(m.value)
    })
  })
  function bounded(task){
    let timer
    return Promise.race([task,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('agent_timeout')),10000)
    })]).finally(()=>clearTimeout(timer))
  }
  function close(){
    if(!closing){
      fail()
      child.stdin.end()
      const timer=setTimeout(()=>child.kill(),5000)
      closing=exit.finally(()=>clearTimeout(timer))
    }
    return closing
  }
  async function call(request){
    requireThat(!closed&&child.connected&&pending.size<32,'not_available')
    const seq=++serial
    try{
      return await bounded(new Promise((resolve,reject)=>{
        pending.set(seq,{resolve,reject})
        child.send({seq,request},e=>{if(e)reject(Error('service_closed'))})
      }))
    }finally{pending.delete(seq)}
  }
  try{
    const info=await bounded(ready)
    return Object.freeze({info,events,call,close,
      approve:digest=>{requireThat(!closed&&/^[a-f0-9]{64}$/.test(digest));return call({op:'approve',digest})}})
  }catch(e){await close();throw e}
}
