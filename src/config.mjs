import {allowed} from './text-policy.mjs'

export const queueDefaults=Object.freeze({maxBatch:5,maxWaitMs:2600,capacity:16})
export const defaults=Object.freeze({...queueDefaults,latencyMs:0,reply:'已收到模拟消息。',fault:'none'})

function fields(input,base){
  if(!input||typeof input!=='object'||Object.getPrototypeOf(input)!==Object.prototype||
    Object.keys(input).some(k=>!Object.hasOwn(base,k)))throw Error('invalid_config')
}
function range(key,n,min,max){
  if(!Number.isSafeInteger(n)||n<min||n>max)throw Error('invalid_'+key)
}
export function queueOptions(input={}){
  fields(input,queueDefaults)
  const q={...queueDefaults,...input}
  range('maxBatch',q.maxBatch,1,5)
  range('maxWaitMs',q.maxWaitMs,0,2600)
  range('capacity',q.capacity,1,16)
  return Object.freeze(q)
}
export function parseConfig(input={}){
  fields(input,defaults)
  const {maxBatch,maxWaitMs,capacity,latencyMs,reply,fault}={...defaults,...input}
  const queue=queueOptions({maxBatch,maxWaitMs,capacity})
  range('latencyMs',latencyMs,0,2000)
  if(!allowed(reply,300))throw Error('invalid_reply')
  if(!['none','lost-submit','lost-receipt'].includes(fault))throw Error('invalid_fault')
  return Object.freeze({...queue,latencyMs,reply,fault})
}
