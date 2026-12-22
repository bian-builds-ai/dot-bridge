import {DatabaseSync} from 'node:sqlite'
import {setTimeout as wait} from 'node:timers/promises'
import {binding,event,SimLink} from '../fixtures/ob-simulator.mjs'
import {parseConfig} from './config.mjs'
import {Engine} from './engine.mjs'
import {allowed} from './text-policy.mjs'

// Each instance owns its own queue, mock service and recipient. No global transport.
export function createSimulation(input={},respond){
  const {maxBatch,maxWaitMs,capacity,latencyMs,fault,reply}=parseConfig(input)
  if(respond!==undefined&&typeof respond!=='function')throw Error('invalid_responder')
  const inbox=new DatabaseSync(':memory:')
  const link=new SimLink(inbox)
  const send=link.request.bind(link)
  let submits=0,queries=0,deliveries=0,failed=false,closing,active
  const results=new Map()
  link.request=async frame=>{
    const ack=await send(frame)
    deliveries++
    if(fault==='lost-receipt'&&deliveries===1)throw Error('lost_receipt')
    return ack
  }
  async function call({op,id,text}){
    if(op==='forget'){
      results.delete(id)
      return {id,state:'erased'}
    }
    if(op==='query'){
      queries++
      return results.get(id)??{id,state:'absent'}
    }
    if(op!=='submit')throw Error('unsupported_operation')
    submits++
    if(results.has(id))return results.get(id)
    const sent=Date.now()
    if(latencyMs)await wait(latencyMs)
    let answer
    try{answer=respond?respond(text):reply}catch{throw Error('responder_failed')}
    if(answer instanceof Promise){
      answer.catch(()=>{})
      throw Error('invalid_reply')
    }
    if(!allowed(answer,300))throw Error('invalid_reply')
    const result={state:'complete',id,answer,ack:200,sent,opened:sent,replied:Date.now()}
    results.set(id,result)
    if(fault==='lost-submit'&&submits===1)throw Error('transient')
    return result
  }
  const engine=new Engine(binding,link,call,undefined,{maxBatch,maxWaitMs,capacity})
  function ready(){
    if(closing||failed)throw Error('closed')
    if(active)throw Error('busy')
  }
  async function processQueue(){
    try{
      const end=Date.now()+5000+capacity*(maxWaitMs+latencyMs+100)
      while(engine.done<engine.accepted){
        if(Date.now()>end)throw Error('deadline')
        await engine.tick()
        if(engine.done<engine.accepted)await wait(20)
      }
      const rows=inbox.prepare('SELECT target,content FROM ob_box ORDER BY remote').all()
      if(rows.some(r=>r.target!==binding.peer))throw Error('wrong_recipient')
      inbox.exec('DELETE FROM ob_box')
      return rows.map(r=>r.content)
    }catch(e){
      failed=true
      throw e
    }
  }
  return Object.freeze({
    receive(id,text){
      ready()
      if(!Number.isInteger(id)||id<1||id>2147483647||typeof text!=='string')return false
      return engine.receive(event(id,[{type:'text',data:{text}}]))
    },
    async drain(){
      ready()
      active=processQueue()
      try{return await active}finally{active=null}
    },
    stats(){
      return {accepted:engine.accepted,filtered:engine.filtered,confirmed:engine.sent,
        submits,queries,deliveries,failed}
    },
    close(){
      return closing??=(async()=>{
        try{
          if(active)await active.catch(()=>{})
          return await engine.stop()
        }finally{
          results.clear()
          inbox.close()
        }
      })()
    }
  })
}
