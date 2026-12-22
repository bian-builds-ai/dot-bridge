// One offline turn. Simulate a responder committing a result before its ACK is lost.
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {createEngine} from '../index.mjs'
import {binding,message,slackDM} from '../fixtures/slack-dm.mjs'

const outbox=[],trace=[]
let turn,retired
async function call({op,id,text},signal){
  signal.throwIfAborted()
  trace.push(op)
  if(retired===id)return {id,state:op==='forget'?'erased':'failed'}
  if(op==='submit'){
    if(turn&&turn.id!==id)throw Error('busy')
    if(turn&&turn.text!==text)throw Error('id_conflict')
    if(!turn){
      const sent=Date.now()
      turn={id,text,result:{id,state:'complete',answer:'Received',ack:200,sent,opened:sent,replied:sent}}
      throw Error('transient')
    }
    return turn.result
  }
  if(op==='query')return turn?.id===id?turn.result:{id,state:'absent'}
  if(op==='forget'&&turn?.id===id){
    retired=id
    turn=undefined
    return {id,state:'erased'}
  }
  throw Error('unsupported_operation')
}

const engine=createEngine({binding,protocol:slackDM(outbox),call,options:{maxWaitMs:0}})
try{
  assert.ok(engine.receive(message('demo','Hello')))
  await engine.tick()
  assert.equal(outbox.length,0)
  await wait(850)
  await engine.tick()
  assert.equal(await engine.stop(),true)
  assert.deepEqual(trace,['submit','query','forget'])
  assert.deepEqual(outbox.map(row=>row.text),['Received'])
  console.log('Offline lost ACK: submit -> query -> forget, one confirmed delivery.')
}finally{await engine.stop()}
