import {randomUUID} from 'node:crypto'
import {allowed} from './text-policy.mjs'

// Offline contract fixture. Each instance represents one owner and one route.
// The bridge and responder receive different capabilities. No HTTP or MCP server.
export function createLocalConnector({clock=Date.now,ttlMs=240000}={}){
  if(typeof clock!=='function'||!Number.isSafeInteger(ttlMs)||ttlMs<1||ttlMs>240000)throw Error('invalid_config')
  let turn=null,closed=false,last=0
  const retired=new Set()
  function retire(){
    retired.add(turn.id)
    turn=null
  }
  function check(){
    if(closed)throw Error('closed')
    const sample=clock()
    if(!Number.isSafeInteger(sample)||sample<0||sample>Number.MAX_SAFE_INTEGER-ttlMs)throw Error('invalid_clock')
    last=Math.max(last,sample)
    if(turn&&(last>=turn.expires||performance.now()>=turn.deadline))retire()
    return last
  }
  async function call(req){
    const now=check()
    const {op,id,text}=req??{}
    if(!['status','submit','query','forget'].includes(op))throw Error('unsupported_operation')
    if(op==='status')return {state:'ready',busy:!!turn}
    if(typeof id!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id))throw Error('invalid_id')
    if(retired.has(id))return {id,state:op==='forget'?'erased':'failed'}
    if(op==='submit'){
      if(!allowed(text,500))throw Error('blocked')
      if(turn&&turn.id!==id)throw Error('busy')
      if(turn&&turn.text!==text)throw Error('id_conflict')
      if(!turn){
        turn={id,text,sent:now,expires:now+ttlMs,deadline:performance.now()+ttlMs,eventId:randomUUID()}
      }
    }
    if(turn?.id!==id)return {id,state:'absent'}
    if(op==='forget'){
      if(turn.replied===undefined)throw Error('pending')
      retire()
      return {id,state:'erased'}
    }
    if(turn.replied===undefined)return {id,state:'pending'}
    const {answer,sent,opened,replied}=turn
    return {id,state:'complete',ack:200,answer,sent,opened,replied}
  }
  function active(eventId){
    const now=check()
    if(!turn||turn.eventId!==eventId||turn.replied!==undefined)throw Error('unavailable')
    return now
  }
  const responder=Object.freeze({
    event(){
      check()
      return turn&&turn.replied===undefined?{eventId:turn.eventId}:null
    },
    read(eventId){
      const now=active(eventId)
      turn.opened??=now
      return turn.text
    },
    reply(eventId,text){
      const now=active(eventId)
      if(turn.opened===undefined)throw Error('unread')
      if(!allowed(text,300))throw Error('blocked')
      turn.answer=text
      turn.replied=now
    }
  })
  return Object.freeze({call,responder,close(){closed=true;turn=null;retired.clear()}})
}
