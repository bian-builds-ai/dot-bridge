import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'

// Event authentication belongs to the adapter. Routing never comes from reply text.
export class Bridge {
  constructor(path,binding) {
    for (const key of ['adapter','account','peer']) if (!binding[key]) throw Error('missing_binding')
    this.binding=Object.freeze({...binding})
    this.db=new DatabaseSync(path)
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS jobs(
        seq INTEGER PRIMARY KEY, adapter TEXT, account TEXT, peer TEXT, source TEXT,
        id TEXT UNIQUE, body TEXT, phase TEXT, queued INTEGER, started INTEGER,
        UNIQUE(adapter,account,peer,source));
      CREATE TABLE IF NOT EXISTS inbox(
        id TEXT PRIMARY KEY REFERENCES jobs(id), peer TEXT, answer TEXT,
        sent INTEGER, opened INTEGER, replied INTEGER, received INTEGER, ack INTEGER);`)
  }
  accept(event) {
    const {adapter,account,peer}=this.binding
    if (!event || event.adapter!==adapter || event.account!==account || event.peer!==peer ||
      event.direction!=='inbound'||event.kind!=='friend'||account===peer||
      typeof event.source!=='string'||!event.source.trim()||event.source.length>128||
      typeof event.text!=='string'||!event.text.trim()||event.text.length>500) return 'rejected'
    const res=this.db.prepare("INSERT OR IGNORE INTO jobs(adapter,account,peer,source,id,body,phase,queued) VALUES(?,?,?,?,?,?,'queued',?)")
      .run(adapter,account,peer,event.source,randomUUID(),event.text,Date.now())
    if(res.changes)return 'queued'
    const prev=this.db.prepare('SELECT body FROM jobs WHERE adapter=? AND account=? AND peer=? AND source=?').get(adapter,account,peer,event.source)
    return prev.body===event.text?'duplicate':'conflict'
  }
  next() {
    const {adapter,account,peer}=this.binding
    return this.db.prepare("SELECT * FROM jobs WHERE adapter=? AND account=? AND peer=? AND phase!='done' ORDER BY seq LIMIT 1").get(adapter,account,peer)
  }
  inbox() {
    const {adapter,account,peer}=this.binding
    return this.db.prepare('SELECT jobs.source,jobs.started,inbox.* FROM inbox JOIN jobs USING(id) WHERE jobs.adapter=? AND jobs.account=? AND jobs.peer=? ORDER BY jobs.seq').all(adapter,account,peer)
  }
  async step(call) {
    const j=this.next()
    if(!j)return 'idle'
    if(j.phase==='failed')throw Error('review_required')
    const id=j.id
    // Query first on restart or lost acknowledgement. The remote ID is stable.
    let r=j.phase==='queued'?{state:'absent',id}:await call({op:'query',id})
    if(r.state==='absent'&&r.id===id){
      this.db.prepare("UPDATE jobs SET phase='waiting',started=COALESCE(started,?) WHERE id=? AND phase!='done'").run(Date.now(),id)
      r=await call({op:'submit',id,text:j.body})
    }
    if(r.id!==id)throw Error('unmatched')
    if(r.state==='failed'){
      this.db.prepare("UPDATE jobs SET phase='failed' WHERE id=? AND phase!='done'").run(id)
      throw Error('review_required')
    }
    if(r.state==='pending')return 'waiting'
    if(r.state!=='complete'||!Number.isInteger(r.ack)||r.ack<200||r.ack>=300||
      ![r.sent,r.opened,r.replied].every(Number.isSafeInteger)||r.sent>r.opened||r.opened>r.replied||
      typeof r.answer!=='string'||!r.answer.trim()||r.answer.length>600)throw Error('invalid_result')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('INSERT OR IGNORE INTO inbox VALUES(?,?,?,?,?,?,?,?)').run(id,j.peer,r.answer,r.sent,r.opened,r.replied,Date.now(),r.ack)
      this.db.prepare("UPDATE jobs SET phase='done' WHERE id=?").run(id)
      this.db.exec('COMMIT')
    }catch(e){this.db.exec('ROLLBACK');throw e}
    return 'done'
  }
  async drain(call,limit=180000,poll=2500){
    const end=Date.now()+limit
    let retries=0
    while(this.next()){
      if(Date.now()>=end)throw Error('deadline')
      try{
        const state=await this.step(call)
        retries=0
        if(state==='waiting')await delay(poll)
      }catch(e){
        if(e.message!=='transient'||++retries>4)throw e
        await delay(Math.min(poll*2**retries,10000))
      }
    }
    return this.inbox()
  }
  close(){if(this.db.isOpen)this.db.close()}
}
