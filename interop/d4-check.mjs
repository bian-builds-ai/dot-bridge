import {oauthDemo} from '../fixtures/oauth-demo.mjs'
import {spawn,spawnSync} from 'node:child_process'
import {resolve,dirname} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'

// Never read application profiles or pass API keys through to the child.
assert.ok(process.argv[2]&&process.argv.length<=4,'expected executable path and optional --loopback')
assert.ok(!process.env.NODE_USE_ENV_PROXY&&!process.execArgv.includes('--use-env-proxy'),'disable environment proxy mode for this process')
const exe=resolve(process.argv[2]),dir=dirname(exe)
assert.match(exe,/^[A-Za-z]:\\/,'local drive required')
assert.equal(createHash('sha256').update(readFileSync(exe)).digest('hex'),'c1a06b0ee0f6f5c50eef66069d97a1936188420717f20f9461e39d5f127932a4')
const envRoot=process.env.SystemRoot
assert.equal(process.platform,'win32')
assert.equal(process.arch,'x64')
assert.ok(Number(process.versions.node.split('.')[0])>=24)
const env={SystemRoot:envRoot,HOME:dir,USERPROFILE:dir,APPDATA:dir,LOCALAPPDATA:dir,TEMP:dir,TMP:dir}
function help(...args){
  const r=spawnSync(exe,args,{env,cwd:dir,encoding:'utf8',timeout:5000,windowsHide:true})
  if(r.error)throw Error('client_'+r.error.code)
  assert.equal(r.status,0)
  return r.stdout
}
assert.match(help('--version'),/^0\.0\.23\+/)
const flags=help('dev','proxy','--help')
for(const flag of ['--listen','--mcp-server-url','--print-json','--duration','--readiness-timeout'])assert.ok(flags.includes(flag))
console.log('PASS Windows x64, Node, pinned executable and offline proxy flags')
if(!process.argv[3])process.exit(0)
assert.equal(process.argv[3],'--loopback')
const d=await oauthDemo()
const child=spawn(exe,['dev','proxy','--listen','127.0.0.1:0','--mcp-server-url',d.resource,'--print-json','--duration','20s','--readiness-timeout','5s'],{cwd:dir,env,windowsHide:true,stdio:['ignore','pipe','pipe']})
const exit=new Promise(resolve=>child.once('close',resolve))
child.on('error',e=>console.error('client_'+e.code))
const timer=setTimeout(()=>child.kill(),25000)
let plaintextBlocked=false,loopbackDenied=false
child.stderr.setEncoding('utf8')
child.stderr.on('data',line=>{
  // Only retain categories. Raw client logs can contain private metadata.
  if(line.includes('base URL must use https'))plaintextBlocked=true
  if(line.includes('forbidden by its access permissions'))loopbackDenied=true
})
try{
  let data='',url
  for await(const chunk of child.stdout.iterator({destroyOnReturn:false})){
    data+=chunk
    if(data.length>16384)throw Error('oversized_readiness')
    try{url=JSON.parse(data).mcp_url}catch{continue}
    break
  }
  if(!url)throw Error(loopbackDenied?'loopback_denied':'client_not_ready')
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d{1,5}\/v1\/mcp\/tunnel_[a-z0-9]+$/)
  const {access_token,refresh_token}=await d.login()
  const headers=d.mcp().headers
  const params={protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'lab',version:'1'}}
  let i=0
  async function rpc(method,p={},extra={},notification=false){
    const r=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(4000),headers:{...headers,...extra},
      body:JSON.stringify({jsonrpc:'2.0',method,params:p,id:notification?undefined:++i})})
    const raw=await r.text()
    let body
    try{body=JSON.parse(raw)}catch{}
    return {status:r.status,session:r.headers.get('mcp-session-id'),challenge:r.headers.has('www-authenticate'),body}
  }
  const denied=await rpc('initialize',params)
  assert.equal(denied.status,401)
  assert.ok(denied.challenge)
  headers.authorization='Bearer '+access_token
  const init=await rpc('initialize',params)
  assert.equal(init.status,200)
  assert.equal(init.body?.result?.protocolVersion,params.protocolVersion)
  assert.ok(init.session)
  headers['mcp-session-id']=init.session
  headers['mcp-protocol-version']=params.protocolVersion
  assert.equal((await rpc('notifications/initialized',{},{},true)).status,202)
  assert.ok((await rpc('tools/list')).body?.result?.tools.some(t=>t.name==='read_event'))
  assert.equal((await rpc('tools/list',{},{origin:'https://example.invalid'})).status,403)
  assert.equal((await rpc('tools/list',{}, {'mcp-session-id':'unknown'})).status,404)
  assert.equal((await rpc('tools/list',{}, {'mcp-protocol-version':'unsupported'})).status,400)
  console.log('PASS challenge, synthetic bearer, initialize, session, tools, Origin and version rejection')
  assert.ok((await rpc('events/list')).body?.result?.events?.length)
  assert.ok((await rpc('events/subscribe',d.f.subscription())).body?.result?.id)
  const id=randomUUID()
  await d.f.call({op:'submit',id,text:'Synthetic input'})
  assert.equal(await d.f.dispatch(),'delivered')
  const {eventId}=JSON.parse(d.f.frames.at(-1).body)
  const tool=async(name,args)=> (await rpc('tools/call',{name,arguments:{eventId,...args}})).body
  const read=await tool('read_event')
  assert.ok(read?.result&&!read.result.isError&&JSON.stringify(read.result).includes('Synthetic input'))
  const answer=await tool('reply_event',{text:'Synthetic reply'})
  assert.ok(answer?.result&&!answer.result.isError)
  assert.equal((await d.f.call({op:'query',id})).answer,'Synthetic reply')
  await d.revoke(refresh_token)
  assert.equal((await rpc('ping')).status,401)
  assert.equal((await d.f.call({op:'status'})).state,'inactive')
  console.log('PASS subscribe, simulated webhook, read, reply and revocation; no hosted tunnel')
}finally{
  if(child.exitCode===null)child.kill()
  clearTimeout(timer)
  await exit
  await d.close()
  if(plaintextBlocked)console.log('NOTICE client declined plaintext OAuth callout targets; OAuth exchange tested directly on loopback only')
}
