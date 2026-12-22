import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {mkdirSync,readFileSync,writeFileSync,unlinkSync,existsSync} from 'node:fs'
import {join} from 'node:path'

const folder=process.platform==='win32'&&process.env.LOCALAPPDATA?join(process.env.LOCALAPPDATA,'Bridge-C14'):null
const file=folder&&join(folder,'device.dpapi')
const requireOK=x=>{if(!x)throw Error('check')}
function protect(b,save){
 const script='$ErrorActionPreference="Stop";Add-Type -AssemblyName System.Security;$b=[Convert]::FromBase64String([Console]::ReadLine());$r=[Security.Cryptography.ProtectedData]::'+(save?'Protect':'Unprotect')+'($b,[Text.Encoding]::UTF8.GetBytes("Bridge-C14"),[Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Write([Convert]::ToBase64String($r))'
 const r=spawnSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-NonInteractive','-Command',script],{input:b.toString('base64')+'\n',timeout:10000,windowsHide:true,maxBuffer:32768})
 try{requireOK(!r.error&&r.status===0&&r.stdout.length>32);return Buffer.from(r.stdout.toString(),'base64')}
 finally{b.fill(0);r.stdout?.fill(0);r.stderr?.fill(0)}
}
const valid=url=>/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.chatgpt\.site$/.test(url)
export const saved=()=>existsSync(file)
const marker=folder&&join(folder,'pending.id')
export const journal={
 read(){try{const id=readFileSync(marker,'utf8');requireOK(/^[a-f0-9-]{36}$/.test(id));return id}catch(e){if(e.code==='ENOENT')return null;throw e}},
 write(id){writeFileSync(marker,id,{flag:'wx',flush:true})},
 remove(){if(existsSync(marker))unlinkSync(marker)}
}
export function erase(){requireOK(!journal.read());if(saved())unlinkSync(file)}
// No credential input until the local Windows user approves this specific site.
function approveStorage(url){
 const question="站点 "+url+" 将在此电脑使用当前 Windows 用户的 DPAPI 加密保存设备凭据。同一用户下的软件可能解密。请确认站点归你本人所有。是否允许保存？"
 const script="$ErrorActionPreference='Stop';$r=(New-Object -ComObject WScript.Shell).Popup('"+question+"',120,'Dot Bridge',292);if($r -ne 6){exit 1};exit 0"
 const r=spawnSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-NonInteractive','-Command',script],{stdio:'ignore',windowsHide:true,timeout:130000})
 requireOK(!r.error&&r.status===0)
}
export async function enroll(url){
 const s=process.stdin
 requireOK(folder&&valid(url)&&s.isTTY&&!saved())
 approveStorage(url)
 requireOK(!saved()&&!journal.read())
 s.setRawMode(true);s.setEncoding('utf8')
 console.log('ready-hidden')
 let token=''
 try{
  for await(const c of s){if(c.includes('\u0003')||token.length>8192)throw Error();token+=c;if(/[\r\n]/.test(c))break}
  token=token.trim()
  requireOK(token.length>16&&!/\s/.test(token))
  mkdirSync(folder,{recursive:true})
  writeFileSync(file,protect(Buffer.from(JSON.stringify({url,token,key:randomBytes(32).toString('hex')})),true),{flag:'wx',flush:true})
 }finally{s.pause();if(!s.destroyed)s.setRawMode(false)}
}
export function restore(){
 const b=protect(readFileSync(file),false)
 try{return device(JSON.parse(b.toString()))}finally{b.fill(0)}
}
export function device({url,key,token},request=fetch){
 requireOK(valid(url)&&/^[a-f0-9]{64}$/.test(key)&&!process.env.NODE_USE_ENV_PROXY)
 const fp=createHash('sha256').update(key).digest('hex').slice(0,16)
 async function post(op,extra={}){
  const r=await request(url+'/device',{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{'OAI-Sites-Authorization':'Bearer '+token,'x-bridge-key':key,'content-type':'application/json'},body:JSON.stringify({op,...extra})})
  if(!r.ok)throw Error(r.status===403?'denied':'unknown')
  return r.json()
 }
 async function status(){
  const {paired,active,until,expiry,firstEnd,priorEnd,renewals,lastAt,platform,pendingId}=await post('status')
  requireOK(paired)
  return {active,until,expiry,firstEnd,priorEnd,renewals,lastAt,platform,pendingId}
 }
 async function query(id,platform=false){
  const r=await post('query',{id,platform})
  requireOK(id&&r.id===id)
  return {id,state:r.state,repliedAt:r.repliedAt,openedAt:r.openedAt,answer:r.answer}
 }
 async function send(text,before=()=>{},requestId,signal){
  requireOK(typeof text==='string'&&text.trim()&&text.length<=180&&!/[\x00-\x09\x0b-\x1f]|https?:|\d{7}|@|密码|验证码|令牌|密钥/i.test(text))
  const s=await status()
  requireOK(s.active&&!s.pendingId&&Math.min(s.expiry,s.until)>Date.now()+30000)
  signal?.throwIfAborted()
  const id=requestId??randomUUID(),start=Date.now()
  before(id)
  const r=await post('submit',{id,text,platform:!!requestId})
  requireOK(r.id===id)
  return {id,start,callbackStatus:r.callbackStatus,ack:r.ack,submittedAt:r.submittedAt,callbackAt:r.callbackAt}
 }
 async function erased(id,platform=false){
  const proof=await post('receipt',{id,platform})
  return proof.id===id&&proof.state==='erased'
 }
 return {url,fp,status,send,query,erased,
  async pair(){const r=await post('pair');requireOK(r.fp===fp);return {fp,approved:r.active}},
  async confirm(id,platform=false){
   requireOK(id)
   const proof=await post('forget',{id,confirmed:true,platform})
   requireOK(proof.id===id&&proof.state==='erased')
  },
  async close(){requireOK((await post('close')).state==='closed')}
 }
}
