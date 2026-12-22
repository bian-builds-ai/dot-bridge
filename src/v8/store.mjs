import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {allowed} from '../text-policy.mjs'
import {requireThat} from './security.mjs'
import {createAuthority} from './oauth.mjs'

const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s)
export function openStore(path,c,v,clock,oauth,onChange){
  let authority
  requireThat(typeof path==='string'&&path.length>0)
  const db=new DatabaseSync(path)
  const run=(sql,...args)=>db.prepare(sql).run(...args)
  const get=(sql,...args)=>db.prepare(sql).get(...args)
  const all=(sql,...args)=>db.prepare(sql).all(...args)
  function transaction(fn){
    db.exec('BEGIN IMMEDIATE')
    try{
      const result=fn()
      db.exec('COMMIT')
      return result
    }finally{if(db.isTransaction)db.exec('ROLLBACK')}
  }
  try{
    db.exec('PRAGMA busy_timeout=2000; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA synchronous=FULL')
    transaction(()=>{
      if(!get("SELECT name FROM sqlite_master WHERE type='table'")){
        db.exec(`CREATE TABLE meta(slot INTEGER PRIMARY KEY,identity TEXT,high INTEGER,rev INTEGER,sub BLOB,until INTEGER);
          CREATE TABLE turns(seq INTEGER PRIMARY KEY,id TEXT UNIQUE,event TEXT UNIQUE,hash TEXT,
            state TEXT,sent INTEGER,expires INTEGER,purge INTEGER,payload BLOB,opened INTEGER,replied INTEGER,
            attempt INTEGER DEFAULT 0,due INTEGER,lease TEXT,leaseEnd INTEGER DEFAULT 0,acked INTEGER DEFAULT 0);
          CREATE TABLE inputs(source TEXT PRIMARY KEY,input TEXT UNIQUE,turn TEXT REFERENCES turns(id) ON DELETE CASCADE);
          CREATE INDEX by_turn ON inputs(turn);
          CREATE INDEX by_purge ON turns(purge);
          CREATE INDEX by_state ON turns(state,seq);`)
        run('INSERT INTO meta VALUES(1,?,0,0,NULL,0)',v.digest('identity'))
      }
      requireThat(get('SELECT identity FROM meta WHERE slot=1')?.identity===v.digest('identity'),'wrong_store')
      const configured=get("SELECT 1 FROM sqlite_master WHERE name='oauth_config'")
      if(oauth){
        requireThat(configured||!get('SELECT 1 FROM meta WHERE sub IS NOT NULL'),'unsubscribe_first')
        authority=createAuthority({db,run,get,c,v,options:oauth,atomic,revoke})
      }else requireThat(!configured,'oauth_required')
      db.exec(`CREATE TABLE IF NOT EXISTS proofs(
        id TEXT PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE,
        reviewEnd INTEGER NOT NULL, receipt TEXT UNIQUE, confirmed INTEGER);
        CREATE TABLE IF NOT EXISTS handoffs(
        id TEXT PRIMARY KEY REFERENCES proofs(id) ON DELETE CASCADE, started INTEGER NOT NULL)`)
      // Earlier complete rows have no proof. Preserve their original expiry.
      run("INSERT OR IGNORE INTO proofs(id,reviewEnd) SELECT id,expires FROM turns WHERE state='complete'")
    })
  }catch(e){db.close();throw e}
  function retire(where,...params){
    run("UPDATE turns SET state='failed',payload=NULL,lease=NULL WHERE state IN ('pending','complete') AND "+where,...params)
  }
  function revoke(){
    run('UPDATE meta SET sub=NULL,until=0,rev=rev+1')
    retire('1')
  }
  function atomic(fn){
    requireThat(db.isOpen,'closed')
    let failed=false,failure,changed=false
    const result=transaction(()=>{
      const meta=get('SELECT * FROM meta WHERE slot=1')
      const revision=meta.rev
      const sample=clock()
      requireThat(Number.isSafeInteger(sample)&&sample>=0&&sample<8e15,'invalid_clock')
      const now=Math.max(sample,meta.high)
      if(now!==meta.high)run('UPDATE meta SET high=?',now)
      if(meta.sub&&meta.until<=now){revoke();meta.sub=null;meta.rev++}
      run('DELETE FROM turns WHERE purge<=?',now)
      retire("state='pending' AND expires<=?",now)
      retire("state='complete' AND id IN (SELECT id FROM proofs WHERE reviewEnd<=?)",now)
      authority?.sweep(now)
      let sub=meta.sub?v.open('subscription',meta.sub):null
      if(authority&&sub&&!authority.active(sub.family)){
        revoke();sub=null;meta.rev++
      }
      if(sub?.previous&&sub.rotateUntil<=now){
        delete sub.previous
        run('UPDATE meta SET sub=?',v.seal('subscription',sub))
      }
      // Expiry must survive even a rejected tool call or a duplicate batch.
      db.exec('SAVEPOINT operation')
      try{return fn({now,sub,rev:meta.rev,until:sub?meta.until:null})}
      catch(e){db.exec('ROLLBACK TO operation');failed=true;failure=e}
      finally{
        db.exec('RELEASE operation')
        if(onChange)changed=get('SELECT rev FROM meta WHERE slot=1').rev!==revision
      }
    })
    // Notify only after commit, including expiry during a rejected request.
    if(changed)Promise.resolve().then(()=>onChange()).catch(()=>{})
    if(failed)throw failure
    return result
  }
  function install(sub,until){
    run('UPDATE meta SET sub=?,until=?,rev=rev+1',v.seal('subscription',sub),until)
  }
  function batch(id){
    return all('SELECT input FROM inputs WHERE turn=? ORDER BY rowid',id).map(row=>row.input)
  }
  const head=()=>get("SELECT * FROM turns WHERE state='pending' ORDER BY seq LIMIT 1")
  function progress(row,now){
    const {id,state,attempt,opened,due,expires}=row
    const leaseEnd=row.lease?row.leaseEnd:null
    const phase=row.acked?(opened==null?'awaiting_read':'awaiting_reply'):
      leaseEnd>now?'leased':due>now?'backoff':attempt>=4?'exhausted':'queued'
    return {id,state,phase,attempt,opened,due,expires,leaseEnd}
  }
  function list({now}){
    return all(`SELECT t.id,t.state,t.attempt,t.opened,t.acked,t.due,t.expires,t.lease,t.leaseEnd,
      p.reviewEnd,p.confirmed,h.started FROM turns t LEFT JOIN proofs p USING(id) LEFT JOIN handoffs h USING(id)
      WHERE t.state!='erased' ORDER BY t.seq`).map(row=>{
      const {id,state,expires,reviewEnd,confirmed}=row
      const phase=confirmed!=null?'confirmed':row.started!=null?
        (state==='complete'?'review':'unconfirmed_closed'):
        state==='failed'?'failed':now>=expires?'review_only':'awaiting_delivery'
      const info=state==='pending'?progress(row,now):{
        id,state:confirmed!=null?'confirmed':state,phase,expires,reviewEnd,confirmed,payloadAvailable:state==='complete'
      }
      return {...info,inputIds:batch(id)}
    })
  }
  function resume({now,sub}){
    requireThat(sub,'not_active')
    const row=head()
    if(!row?.acked)return null
    return {eventId:row.event,phase:progress(row,now).phase,expires:row.expires}
  }
  function inspect({sub},id){
    requireThat(sub&&uuid(id),'unavailable')
    const row=get("SELECT payload FROM turns WHERE id=? AND state='complete'",id)
    requireThat(row,'unavailable')
    return {id,answer:v.open(id,row.payload).answer}
  }
  function acknowledge({now,sub},{binding,id,receipt}){
    requireThat(uuid(id))
    requireThat(sub,'not_active')
    requireThat(['adapter','account','peer'].every(k=>binding?.[k]===c[k]),'wrong_route')
    requireThat(typeof receipt==='string'&&receipt.trim()&&receipt.length<=256,'invalid_receipt')
    const row=get('SELECT t.state,p.receipt FROM turns t JOIN proofs p USING(id) WHERE id=?',id)
    const hash=v.digest('receipt',receipt)
    requireThat(row&&(row.state==='complete'||row.receipt!=null),'unavailable')
    if(row.receipt)requireThat(row.receipt===hash,'receipt_conflict')
    else requireThat(run("UPDATE OR IGNORE proofs SET receipt=?,confirmed=? WHERE id=?",hash,now,id).changes,'receipt_conflict')
    return {id,state:'confirmed'}
  }
  function bridge({now,sub},req,meta){
    const {op,id,text}=req
    if(op==='status'){
      const row=head()
      return {state:sub?'ready':'inactive',busy:!!row,head:row?progress(row,now):null}
    }
    requireThat(uuid(id)&&['query','submit','forget'].includes(op))
    const row=get('SELECT * FROM turns WHERE id=?',id)
    if(op==='forget'){
      if(!row)return {id,state:'absent'}
      requireThat(row.state!=='pending','pending')
      if(row.state==='complete')requireThat(get('SELECT confirmed FROM proofs WHERE id=?',id)?.confirmed!=null,'unconfirmed')
      run("UPDATE turns SET state='erased',payload=NULL WHERE id=?",id)
      return {id,state:'erased'}
    }
    if(op==='submit'){
      requireThat(sub,'not_active')
      requireThat(allowed(text,500),'blocked')
      const parts=meta?.parts??[{id,source:id}]
      requireThat(Array.isArray(parts)&&parts.length>=1&&parts.length<=5&&parts[0]?.id===id)
      const entries=parts.map(p=>{
        requireThat(uuid(p.id)&&typeof p.source==='string'&&p.source.trim()&&p.source.length<=128)
        return [p.id,v.digest('source',p.source)]
      })
      const hash=v.digest('request',text,entries)
      if(row)requireThat(row.hash===hash,'id_conflict')
      else{
        if(meta?.expiresAt!==undefined)requireThat(Number.isSafeInteger(meta.expiresAt))
        const expires=Math.min(now+c.eventTtlMs,meta?.expiresAt??now+c.eventTtlMs)
        requireThat(Number.isSafeInteger(expires)&&expires>now,'expired')
        requireThat(get('SELECT count(*) AS n FROM turns').n<c.capacity,'capacity')
        run(`INSERT INTO turns(id,event,hash,state,sent,expires,purge,payload,due)
          VALUES(?,?,?,'pending',?,?,?,?,?)`,id,randomUUID(),hash,now,expires,expires+c.retentionMs,v.seal(id,{text}),now)
        for(const [input,source] of entries){
          requireThat(run('INSERT OR IGNORE INTO inputs VALUES(?,?,?)',source,input,id).changes,'duplicate_source')
        }
        return {id,state:'pending'}
      }
    }
    if(!row)return {id,state:'absent'}
    // Bridge.step treats complete as sendable. Never expose a confirmed reply for replay.
    if(row.state==='erased'||row.state==='failed'){
      const confirmed=get('SELECT confirmed FROM proofs WHERE id=?',id)?.confirmed!=null
      if(confirmed)return {id,state:'failed',reason:'confirmed'}
    }
    if(row.state==='complete'){
      const proof=get('SELECT confirmed FROM proofs WHERE id=?',id)
      if(proof?.confirmed==null&&get('SELECT 1 FROM handoffs WHERE id=?',id))
        return {id,state:'failed',reason:'review_only'}
      if(!proof||proof.confirmed!=null||row.expires<=now)return {id,state:'failed',reason:proof?.confirmed!=null?'confirmed':'review_only'}
      const {sent,opened,replied}=row
      return {id,state:'complete',sent,opened,replied,ack:200,answer:v.open(id,row.payload).answer}
    }
    return row.state==='pending'?progress(row,now):{id,state:'failed'}
  }
  // Private, single-route IPC. Commit the handoff before returning any plaintext.
  function agent(ctx,op,id,receipt){
    const {sub,now,until}=ctx
    if(op==='outcome'){
      requireThat(uuid(id))
      const row=get(`SELECT t.state,p.confirmed FROM handoffs h JOIN proofs p USING(id)
        JOIN turns t USING(id) WHERE h.id=?`,id)
      const state=!row?'absent':row.confirmed!=null?'confirmed':
        row.state==='complete'?'review':'unconfirmed_closed'
      return {id,state}
    }
    if(op==='confirm'){
      requireThat(get('SELECT 1 FROM handoffs WHERE id=?',id),'unavailable')
      const result=acknowledge(ctx,{binding:c,id,receipt})
      bridge(ctx,{op:'forget',id})
      return result
    }
    if(!sub)return {state:'inactive'}
    // Only a live, still-confirmable handoff may block another delivery.
    // Failed turns retain their independent input and handoff tombstones until purge.
    const review=get(`SELECT h.id,p.reviewEnd FROM handoffs h JOIN proofs p USING(id)
      JOIN turns t USING(id) WHERE t.state='complete' AND p.confirmed IS NULL AND p.reviewEnd>? LIMIT 1`,now)
    const expiresAt=authority?Math.min(until,authority.familyEnd(sub.family)):until
    if(review)return op==='status'?
      {state:'review',id:review.id,now,reviewEnd:review.reviewEnd,refreshBefore:expiresAt}:
      {state:'review',id:review.id}
    const row=get("SELECT t.id FROM turns t JOIN proofs p USING(id) WHERE state='complete' AND confirmed IS NULL AND expires>? ORDER BY seq LIMIT 1",now)
    if(op==='take'){
      if(!row)return {state:'empty'}
      const reply=bridge(ctx,{op:'query',id:row.id})
      requireThat(reply.state==='complete','unavailable')
      run('INSERT INTO handoffs VALUES(?,?)',row.id,now)
      return {...reply,expiresAt:get('SELECT expires FROM turns WHERE id=?',row.id).expires}
    }
    requireThat(op==='status')
    return {...bridge(ctx,{op:'status'}),available:!!row,refreshBefore:expiresAt,now}
  }
  function tool({now,sub},name,{eventId,text}){
    requireThat(sub&&uuid(eventId),'unavailable')
    const row=get('SELECT * FROM turns WHERE event=?',eventId)
    requireThat(row&&row.expires>now,'unavailable')
    if(name==='reply_event'&&row?.state==='complete'){
      requireThat(v.open(row.id,row.payload).answer===text,'unavailable')
      return {accepted:true}
    }
    requireThat(row?.attempt>0&&row.state==='pending','unavailable')
    if(name==='read_event'){
      run('UPDATE turns SET opened=COALESCE(opened,?),acked=1 WHERE id=?',now,row.id)
      return {text:v.open(row.id,row.payload).text}
    }
    requireThat(row.opened!=null,'unread')
    requireThat(allowed(text,300),'blocked')
    run("UPDATE turns SET payload=?,state='complete',replied=? WHERE id=?",v.seal(row.id,{answer:text}),now,row.id)
    run('INSERT INTO proofs(id,reviewEnd) VALUES(?,?)',row.id,row.expires+c.reviewTtlMs)
    return {accepted:true}
  }
  function claim({now,sub,rev}){
    requireThat(sub,'not_active')
    const row=head()
    if(!row)return 'idle'
    const {phase}=progress(row,now)
    if(phase==='exhausted'){retire('id=?',row.id);return 'failed'}
    if(phase!=='queued')return phase
    const lease=randomUUID()
    run('UPDATE turns SET lease=?,leaseEnd=?,attempt=attempt+1 WHERE id=?',lease,now+5000,row.id)
    return {lease,event:row.event,sent:row.sent,attempt:row.attempt+1,sub,now,rev}
  }
  function finish({now,rev},job,status){
    const row=get("SELECT acked FROM turns WHERE event=? AND lease=? AND state IN ('pending','complete')",job.event,job.lease)
    if(!row)return 'stale'
    if(status===410||status===401||status===403){
      if(rev!==job.rev){
        if(row.acked)return 'stale'
        retire('event=?',job.event)
        return 'failed'
      }
      revoke()
      return 'revoked'
    }
    if(row.acked){
      run('UPDATE turns SET lease=NULL WHERE event=?',job.event)
      return 'already_read'
    }
    if(status>=200&&status<300){
      run('UPDATE turns SET acked=1,lease=NULL WHERE event=?',job.event)
      return 'delivered'
    }
    if(job.attempt>=4||!(status==null||status>=500||status===408||status===429)){
      retire('event=?',job.event)
      return 'failed'
    }
    run('UPDATE turns SET lease=NULL,leaseEnd=0,due=? WHERE event=?',now+1000*2**(job.attempt-1),job.event)
    return 'retry'
  }
  return {authority,atomic,agent,bridge,install,revoke,tool,claim,finish,list,resume,inspect,acknowledge,close(){if(db.isOpen)db.close()}}
}
