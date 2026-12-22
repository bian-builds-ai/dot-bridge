import {Adapter} from './adapter.mjs'
const mid=n=>Number.isInteger(n)&&n>=-2147483648&&n<=2147483647
const uid=n=>Number.isSafeInteger(n)&&n>0
function plain(m){
  if(typeof m==='string'){
    if(/\[CQ:/i.test(m))return null
    return m.replaceAll('&#91;','[').replaceAll('&#93;',']').replaceAll('&amp;','&')
  }
  if(!Array.isArray(m)||!m.length||m.some(s=>s?.type!=='text'||typeof s.data?.text!=='string'))return null
  return m.map(s=>s.data.text).join('')
}
function validateReply(text){
  if(Buffer.byteLength(text)>1024||text.includes('\0'))throw Error('text_review_required')
}
function protocolFor(link,b,now,ttl,current){
  if(!Number.isSafeInteger(ttl)||ttl<=0||link.account!==b.account||b.adapter!=='onebot11')throw Error('wrong_binding')
  return {
    name:'onebot11',
    decode(e){
      if(e?.post_type!=='message'||e.message_type!=='private'||e.sub_type!=='friend'||
        !uid(e.self_id)||!uid(e.user_id)||e.sender?.user_id!==e.user_id||e.group_id!=null||
        e.self_id===e.user_id||!mid(e.message_id)||!Number.isSafeInteger(e.time)||
        !Number.isSafeInteger(e.time*1000)||e.time*1000>now()+5000||e.time*1000+ttl<=now())return null
      return {adapter:this.name,account:String(e.self_id),peer:String(e.user_id),source:String(e.message_id),
        kind:'friend',direction:'inbound',text:plain(e.message)}
    },
    async send(r){
      if(link.account!==b.account||r.peer!==b.peer||!current(r.id))throw Error('blocked')
      const request={action:'send_private_msg',params:{user_id:Number(b.peer),message:[{type:'text',data:{text:r.answer}}]},echo:r.id}
      const ack=JSON.parse(await link.request(JSON.stringify(request)))
      if(ack?.echo!==r.id||ack.status!=='ok'||ack.retcode!==0||!mid(ack.data?.message_id))throw Error('invalid_ack')
      return String(ack.data.message_id)
    }
  }
}
// In-memory engine. The core owns the deadline for every member of a batch.
export function onebotProtocol(link,route){
  const binding=Object.freeze({...route})
  const ttl=240000
  const wire=protocolFor(link,binding,Date.now,ttl,()=>true)
  return {
    name:wire.name,validateReply,
    get connected(){return !!link.connected&&link.account===binding.account},
    confirmed:id=>link.confirmed?.(id),
    decode(raw){
      if(typeof raw!=='string'||raw.length>32000)return null
      let e
      try{e=JSON.parse(raw)}catch{return null}
      const msg=e?.message
      if(!Array.isArray(msg)||msg.length!==1||msg[0]?.type!=='text')return null
      const event=wire.decode(e)
      return event&&{...event,expiresAt:e.time*1000+ttl}
    },
    send:r=>wire.send(r)
  }
}
// Durable low-level adapter keeps its existing on-disk deadline format.
export function onebot11(bridge,link,{now=Date.now,ttl=180000,timeout=12000}={}){
  const {db,binding:b}=bridge
  const current=id=>db.prepare('SELECT until_ms FROM ob_deadline WHERE id=?').get(id)?.until_ms>now()
  const protocol=protocolFor(link,b,now,ttl,current)
  db.exec('CREATE TABLE IF NOT EXISTS ob_deadline(id TEXT PRIMARY KEY REFERENCES jobs(id),until_ms INTEGER NOT NULL)')
  const adapter=new Adapter(bridge,protocol,timeout)
  return {
    validateReply,
    receive(frame){
      let e
      try{if(typeof frame!=='string'||frame.length>32000)return 'rejected';e=JSON.parse(frame)}catch{return 'rejected'}
      if(link.account!==b.account)return 'rejected'
      db.exec('BEGIN IMMEDIATE')
      try{
        const state=adapter.receive(e)
        if(state==='queued')db.prepare('INSERT INTO ob_deadline SELECT id,? FROM jobs WHERE adapter=? AND account=? AND peer=? AND source=?')
          .run(e.time*1000+ttl,b.adapter,b.account,b.peer,String(e.message_id))
        db.exec('COMMIT')
        return state
      }catch(err){db.exec('ROLLBACK');throw err}
    },
    check(id){
      if(!current(id))throw Error('expired')
      if(!link.connected||link.account!==b.account)throw Error('disconnected')
    },
    async flush(){
      for(const row of bridge.inbox()){
        const record=db.prepare('SELECT state FROM delivery WHERE id=?').get(row.id)
        if(!record){this.check(row.id);validateReply(row.answer)}
        else if(record.state!=='confirmed')throw Error('review_required')
      }
      await adapter.flush()
    }
  }
}
