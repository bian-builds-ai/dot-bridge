import {group} from './burst.mjs'

// Optional pre-submit buffer for already validated, deduplicated, durable input.
// The caller retains the source rows until its own durable delivery confirmation.
export class BurstQueue {
  constructor(windowMs=2200){
    group([],windowMs)
    this.windowMs=windowMs
    this.pending=[]
    this.active=null
  }
  push(message){
    const last=this.pending.at(-1)??this.active?.parts.at(-1)
    group(last?[last,message]:[message],this.windowMs)
    this.pending.push(Object.freeze({...message}))
  }
  take(now){
    if(!Number.isSafeInteger(now))throw Error('invalid_time')
    if(this.active||!this.pending.length)return null
    const first=group(this.pending,this.windowMs)[0]
    if(now<first.release)return null
    this.pending.splice(0,first.parts.length)
    Object.freeze(first.parts)
    this.active=Object.freeze(first)
    return this.active
  }
  confirm(batch){
    if(!this.active||this.active!==batch)throw Error('unmatched')
    this.active=null
  }
}
