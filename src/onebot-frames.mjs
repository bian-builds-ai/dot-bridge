// Pure frame dispatcher for an already authenticated single-account connection.
// No transport creation. No automatic reconnection, authentication or sending.
export class OneBotFrames {
  #pending=new Map()
  #open=false
  constructor(account,write,timeout=8000){
    if(!/^[1-9]\d*$/.test(account)||!Number.isSafeInteger(Number(account))||typeof write!=='function')throw Error('binding')
    Object.defineProperty(this,'account',{value:String(account)})
    this.write=write
    this.timeout=timeout
  }
  get connected(){return this.#open}
  close(){
    this.#open=false
    for(const p of this.#pending.values())p.fail(Error('disconnected'))
  }
  receive(frame,onMessage){
    if(typeof frame!=='string'||frame.length>32000)return 'ignored'
    let x
    try{x=JSON.parse(frame)}catch{return 'ignored'}
    if(!x||typeof x!=='object'||Array.isArray(x))return 'ignored'
    if(Object.hasOwn(x,'post_type')){
      if(x.self_id!==Number(this.account)){this.close();return 'foreign'}
      if(x.post_type==='meta_event'){
        if(x.meta_event_type==='lifecycle'&&x.sub_type==='connect')this.#open=true
        if(x.meta_event_type==='heartbeat'&&x.status?.online===false)this.close()
        return 'meta'
      }
      if(!this.#open||x.post_type!=='message')return 'ignored'
      return onMessage(frame)
    }
    const p=this.#pending.get(x.echo)
    if(!p||!this.#open)return 'ignored'
    p.ok(frame)
    return 'response'
  }
  request(frame){
    const {echo,action}=JSON.parse(frame)
    if(!this.#open||typeof echo!=='string'||!echo||this.#pending.has(echo)||action!=='send_private_msg')
      return Promise.reject(Error('invalid_request'))
    return new Promise((resolve,reject)=>{
      const finish=(fn,v)=>{
        if(this.#pending.get(echo)!==entry)return
        this.#pending.delete(echo)
        clearTimeout(timer)
        fn(v)
      }
      const entry={ok:x=>finish(resolve,x),fail:e=>finish(reject,e)}
      const timer=setTimeout(()=>entry.fail(Error('timeout')),this.timeout)
      this.#pending.set(echo,entry)
      try{Promise.resolve(this.write(frame)).catch(entry.fail)}catch(e){entry.fail(e)}
    })
  }
}
