// A protocol supplies name, decode(event,binding), send(receipt,binding) => remote id.
export class Adapter {
  constructor(bridge,protocol,timeout=12000){
    if(protocol.name!==bridge.binding.adapter)throw Error('adapter_mismatch')
    this.bridge=bridge
    this.protocol=protocol
    this.timeout=timeout
    bridge.db.exec(`CREATE TABLE IF NOT EXISTS delivery(
      id TEXT PRIMARY KEY REFERENCES inbox(id), state TEXT NOT NULL, remote TEXT, confirmed INTEGER)`)
  }
  receive(event){
    return this.bridge.accept(this.protocol.decode(event,this.bridge.binding))
  }
  async flush(){
    const {db,binding}=this.bridge
    for(const r of this.bridge.inbox()){
      if(r.peer!==binding.peer)throw Error('bad_target')
      // Claim before any external call. A crash after claim requires reconciliation.
      if(!db.prepare("INSERT OR IGNORE INTO delivery(id,state) VALUES(?,'sending')").run(r.id).changes){
        if(db.prepare('SELECT state FROM delivery WHERE id=?').get(r.id).state==='confirmed')continue
        throw Error('review_required')
      }
      let timer
      try{
        const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('timeout')),this.timeout)})
        const remote=await Promise.race([this.protocol.send(r,binding),deadline])
        if(typeof remote!=='string'||!remote.trim()||remote.length>256)throw Error('invalid_ack')
        db.prepare("UPDATE delivery SET state='confirmed', remote=?, confirmed=? WHERE id=?").run(remote,Date.now(),r.id)
      }catch{
        db.prepare("UPDATE delivery SET state='unknown' WHERE id=?").run(r.id)
        throw Error('review_required')
      }finally{clearTimeout(timer)}
    }
  }
}
