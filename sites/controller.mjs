export function controller(d,log,clear){
 let paused=false,busy=false,closed=false,displayed=null,flight=null
 // A legacy 403 alone cannot distinguish a pending application from an expired grant.
 let approvalUntil=0,reviewable=false
 const awaiting=()=>Date.now()<approvalUntil
 async function sync(){
  const s=await d.status(),id=s.pendingId
  approvalUntil=0
  const marker=log.read()
  if(s.platform)return {...s,phase:'review',paused}
  if(marker&&id!==marker){
   if(id||!await d.erased(marker)||log.read()!==marker)return {...s,phase:'review',paused}
   log.remove()
  }
  if(id){
   const r=await d.query(id)
   if(r.state==='complete'&&r.answer)displayed=id
   return {...s,...r,phase:r.state,paused}
  }
  displayed=null
  flight=null
  return {...s,phase:s.active?'ready':'waiting',paused}
 }
 return async({op,id,text,disconnected})=>{
  if(busy||closed)return {phase:closed?'closed':'busy'}
  busy=true
  try{
   const reviewed=reviewable
   reviewable=false
   if(op==='clear'){
    if(!reviewed||disconnected!==true||awaiting()||log.read()||flight||displayed)throw Error('locked')
    // Never infer disconnection from 403. Require owner confirmation and veto on a live or unreachable site.
    try{await d.status();throw Error('locked')}
    catch(e){if(e.message!=='denied')throw e}
    if(log.read())throw Error('locked')
    clear();closed=true;return {phase:'cleared'}
   }
   if(op==='pair'){
    if(!reviewed||awaiting()||log.read()||flight||displayed)throw Error('locked')
    const p=await d.pair()
    if(!p.approved){
     approvalUntil=Date.now()+600000
     return {phase:'approval',paused}
    }
   }
   else if(op==='pause')paused=true
   else if(op==='resume')paused=false
   else if(op==='send'){
    if(paused||log.read())throw Error('locked')
    const t=await d.send(text,log.write)
    flight=t
    return {phase:'pending',id:t.id,paused}
   }else if(op==='poll'){
    if(!id||id!==flight?.id||id!==log.read())throw Error('locked')
    const r=await d.query(id)
    if(r.state==='complete'&&r.answer)displayed=id
    return {...r,phase:r.state,paused,elapsed:Date.now()-flight.start,
     callback:flight.callbackAt-flight.submittedAt,
     opened:r.openedAt?r.openedAt-flight.submittedAt:null}
   }else if(op==='confirm'){
    if(!id||displayed!==id)throw Error('locked')
    await d.confirm(id)
    if(log.read()===id)log.remove()
    displayed=null
   }else if(op==='close'){
    if(log.read()||(await d.status()).pendingId)throw Error('locked')
    await d.close()
    clear();closed=true
    return {phase:'closed'}
   }else if(op!=='status')throw Error('locked')
   return await sync()
  }catch(e){
   if(e.message==='denied'){
    try{
     if(log.read()||flight||displayed)return {phase:'review',paused}
    }catch{return {phase:'locked',paused}}
    if(awaiting())return {phase:'approval',paused}
    reviewable=op==='status'
    return {phase:'denied',paused,reviewable}
   }
   return {phase:e.message==='locked'?'locked':'offline',paused}
  }finally{busy=false}
 }
}
