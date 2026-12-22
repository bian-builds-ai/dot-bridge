import {Bridge} from './bridge.mjs'
import {group} from './burst.mjs'
import {setTimeout as wait} from 'node:timers/promises'

// One durable owner queue per SQLite file. Adapters keep their original ingress API.
export class QueuedBridge extends Bridge {
  constructor(path,binding,{windowMs=2200}={}){
    group([],windowMs)
    super(path,binding)
    this.windowMs=windowMs
    this.db.exec(`CREATE TABLE IF NOT EXISTS batches(
      part TEXT PRIMARY KEY REFERENCES jobs(id),head TEXT NOT NULL REFERENCES jobs(id));
      CREATE INDEX IF NOT EXISTS batch_head ON batches(head);
      CREATE TABLE IF NOT EXISTS queue_owner(slot INTEGER PRIMARY KEY CHECK(slot=1),route TEXT);`)
    const key=JSON.stringify([binding.adapter,binding.account,binding.peer])
    this.db.prepare('INSERT OR IGNORE INTO queue_owner VALUES(1,?)').run(key)
    if(this.db.prepare('SELECT route FROM queue_owner').get().route!==key){
      this.close()
      throw Error('wrong_queue')
    }
  }
  next(){
    return this.db.prepare("SELECT * FROM jobs WHERE phase NOT IN ('done','joined') ORDER BY seq LIMIT 1").get()
  }
  members(id){
    return this.db.prepare('SELECT j.* FROM jobs j JOIN batches b ON b.part=j.id WHERE b.head=? ORDER BY j.seq').all(id)
  }
  async flush(channel){
    if(!channel)return
    // Recheck each original deadline even after a crash between commit and send.
    const unsent=this.db.prepare(`SELECT i.id,i.answer FROM inbox i
      LEFT JOIN delivery d ON d.id=i.id WHERE d.id IS NULL`).all()
    for(const row of unsent){
      const parts=this.members(row.id)
      if(!parts.length)throw Error('untracked_job')
      for(const part of parts)channel.check?.(part.id)
      channel.validateReply?.(row.answer)
    }
    await channel.flush()
  }
  freeze(){
    const db=this.db
    db.exec('BEGIN IMMEDIATE')
    try{
      const j=this.next()
      if(!j)return null
      if(['account','peer','adapter'].some(k=>j[k]!==this.binding[k]))throw Error('wrong_queue')
      if(j.phase==='failed')throw Error('review_required')
      if(this.members(j.id).length)return j
      if(j.phase!=='queued')throw Error('untracked_job')
      const rows=db.prepare("SELECT *,queued AS at,body AS text FROM jobs WHERE phase='queued' ORDER BY seq LIMIT 501").all()
      const batch=group(rows,this.windowMs)[0]
      if(batch.release>Date.now())return {delay:batch.release-Date.now()}
      for(const part of batch.parts){
        db.prepare('INSERT INTO batches VALUES(?,?)').run(part.id,j.id)
        if(part.id!==j.id)db.prepare("UPDATE jobs SET phase='joined' WHERE id=?").run(part.id)
      }
      return j
    }catch(e){db.exec('ROLLBACK');throw e}
    finally{if(db.isTransaction)db.exec('COMMIT')}
  }
  async step(call,channel){
    if(this.busy)throw Error('already_running')
    this.busy=true
    try{
      await this.flush(channel)
      const j=this.freeze()
      if(!j)return 'idle'
      if(j.delay!=null)return 'collecting'
      const members=this.members(j.id)
      const check=()=>{for(const part of members)channel?.check?.(part.id)}
      if(j.phase==='queued')check()
      const state=await super.step(async req=>{
        if(req.id!==j.id)throw Error('head_changed')
        if(req.op==='submit'){
          check()
          req={...req,text:members.map(x=>x.body).join('\n')}
        }
        return call(req)
      })
      if(state==='done')await this.flush(channel)
      return state
    }finally{this.busy=false}
  }
  async drain(call,limit=420000,poll=1500,channel){
    const end=Date.now()+limit
    let retry=0
    while(Date.now()<end){
      try{
        const state=await this.step(call,channel)
        retry=0
        if(state==='idle')return this.inbox()
        if(state==='waiting')await wait(poll)
        if(state==='collecting')await wait(Math.min(50,poll))
      }catch(e){
        if(!['busy','transient','disconnected','head_changed'].includes(e.message))throw e
        // The original UUID is queried by Bridge.step before another submit.
        await wait(Math.min(5000,poll*2**Math.min(3,retry++)))
      }
    }
    throw Error('deadline')
  }
}
