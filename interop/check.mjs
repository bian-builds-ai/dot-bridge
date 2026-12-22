// Optional SDK lab. Resolve dependencies from a separate, explicitly selected install.
import {createRequire} from 'node:module'
import {resolve,join} from 'node:path'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {randomBytes,randomUUID} from 'node:crypto'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import config from '../examples/v8-offline.json' with {type:'json'}
const redirectUri='http://127.0.0.1:9876/callback'

const load=createRequire(resolve(process.argv[2]??'interop','package.json'))
if(!['v1','v2'].includes(process.argv[3]))throw Error('select v1 or v2')
const v2=process.argv[3]==='v2'
const sdk=v2?load('@modelcontextprotocol/client'):null
const {Client}=sdk??load('@modelcontextprotocol/sdk/client/index.js')
const {StreamableHTTPClientTransport}=sdk??load('@modelcontextprotocol/sdk/client/streamableHttp.js')
const {auth,UnauthorizedError}=sdk??load('@modelcontextprotocol/sdk/client/auth.js')
const {z}=load('zod')
const check=(ok,reason)=>{if(!ok)throw Error(reason)}
const scope='discover subscribe read reply'
const tmp=mkdtempSync(join(tmpdir(),'sdk-v8-'))
let now=Date.now(),d,client,transport,tokens,verifier,state,code,expected,issuer
const options={path:join(tmp,'test.sqlite'),key:randomBytes(32).toString('base64')}
let host,exit
async function command(op,value){
  const signal=AbortSignal.timeout(6000)
  const reply=once(host,'message',{signal})
  host.send({op,value})
  const [msg]=await reply
  check(!msg.failed,'host')
  return msg.result
}
async function start(){
  host=fork(new URL('./host.mjs',import.meta.url),[],{windowsHide:true})
  exit=once(host,'exit')
  d=await command('open',{...options,now})
  check(/^http:\/\/127\.0\.0\.1:\d{5}$/.test(d.origin)&&d.resource===d.origin+'/mcp','origin')
}
async function stop(crash=false){
  if(!host)return
  const timeout=setTimeout(()=>host.kill(),6000)
  try{
    if(crash)check(host.kill('SIGKILL'),'kill failed')
    else if(!host.connected)host.kill()
    else host.send({op:'stop'})
    const [status,signal]=await exit
    if(crash)check(signal==='SIGKILL'||(Number.isInteger(status)&&status!==0),'expected abrupt exit')
    else check(status===0,'exit')
  }finally{clearTimeout(timeout);host=null}
}
async function rejected(access){
  const r=await local(d.resource,{method:'POST',headers:{authorization:'Bearer '+access}})
  await r.body?.cancel()
  return r.status===401
}
async function form(path,params){
  const r=await local(issuer+path,{method:'POST',body:new URLSearchParams({client_id:d.client_id,...params})})
  await r.body?.cancel()
  return r.status
}
async function revoke(){
  check(await form('/revoke',{token:tokens.refresh_token})===200,'revoke')
}
const paths=new Set()
let discovery,callback,exchanges=0,negotiated
let last='',phase='start'
async function local(input,init={}){
  const u=new URL(input.url??input)
  check(u.origin===issuer&&!u.username&&!u.password,'origin')
  const response=await fetch(input,{...init,redirect:'manual',
    signal:AbortSignal.any([AbortSignal.timeout(5000),...(init.signal?[init.signal]:[])])})
  if(u.pathname==='/token')exchanges++
  if(u.pathname==='/mcp'&&response.headers.has('mcp-session-id')&&response.status===200){
    const frame=await response.clone().json()
    if(frame.result?.protocolVersion)negotiated=frame.result.protocolVersion
  }
  paths.add(u.pathname)
  last=u.pathname+' '+response.status
  if(u.pathname==='/.well-known/oauth-authorization-server'){
    const meta=await response.clone().json()
    check(meta.issuer===issuer&&meta.authorization_response_iss_parameter_supported===true,'issuer')
  }
  return response
}
const provider={
  discoveryState:()=>discovery,
  saveDiscoveryState:value=>{discovery=value},
  redirectUrl:redirectUri,
  clientMetadata:{redirect_uris:[redirectUri],token_endpoint_auth_method:'none',scope},
  clientInformation:()=>({client_id:d.client_id,issuer}),
  state:()=>state=randomBytes(24).toString('hex'),
  saveCodeVerifier:v=>{verifier=v},
  codeVerifier:()=>verifier,
  tokens:()=>tokens,
  saveTokens:t=>{tokens=t},
  async redirectToAuthorization(url){
    const p=Object.fromEntries(url.searchParams)
    check(url.origin===issuer&&url.pathname==='/authorize'&&p.client_id===d.client_id&&
      p.state===state&&p.resource===d.resource&&p.redirect_uri===redirectUri&&
      p.scope===expected&&p.code_challenge_method==='S256','request')
    await command('approve',p)
    const response=await local(url)
    check(response.status===302,'authorize')
    const cb=new URL(response.headers.get('location')),q=cb.searchParams
    check(cb.origin+cb.pathname===redirectUri&&!cb.hash&&q.get('state')===state&&
      q.get('iss')===issuer&&!q.has('error')&&q.has('code'),'redirect')
    callback=q
    code=q.get('code')
  }
}
async function connect(){
  client=new Client({name:'sdk-lab',version:'1.0'},{capabilities:{},supportedProtocolVersions:['2025-11-25']})
  transport=new StreamableHTTPClientTransport(new URL(d.resource),{authProvider:provider,fetch:local})
  negotiated=undefined
  await client.connect(transport)
  check(negotiated==='2025-11-25','protocol')
}
async function authorize(extra={}){
  return auth(provider,{serverUrl:new URL(d.resource),fetchFn:local,scope,...extra})
}
async function run(){
  await start()
  issuer=d.origin
  phase='401 discovery'
  expected='discover'
  try{await connect();throw Error('unexpected_session')}
  catch(e){if(!(e instanceof UnauthorizedError))throw e}
  check(code&&paths.has('/.well-known/oauth-protected-resource/mcp')&&
    paths.has('/.well-known/oauth-authorization-server'),'discovery')
  await transport.finishAuth(v2?callback:code)
  await client.close()
  await connect()
  check((await client.listTools()).tools.length===2&&tokens.scope==='discover','tools')
  await transport.terminateSession()
  await client.close()
  await revoke()
  tokens=code=discovery=undefined
  console.log('PASS SDK challenge, discovery, PKCE, tools and DELETE')

  phase='extended scope'
  expected=scope
  check(await authorize()==='REDIRECT'&&code,'consent')
  if(v2){
    const before=exchanges
    let refused=false
    try{await authorize({authorizationCode:code,iss:'https://wrong.invalid'})}
    catch(e){refused=e.constructor.name==='IssuerMismatchError'}
    check(refused&&exchanges===before&&!tokens,'issuer mismatch')
    console.log('PASS v2 issuer mismatch rejected before exchange')
  }
  check(await authorize({authorizationCode:code,iss:callback.get('iss')})==='AUTHORIZED'&&tokens.scope===scope,'exchange')
  await connect()
  phase='subscription'
  const events=await client.request({method:'events/list',params:{}},
    z.object({events:z.array(z.object({name:z.string()}))}))
  check(events.events[0].name==='bridge.message','event')
  await client.request({method:'events/subscribe',params:{
    name:'bridge.message',arguments:{route:config.route},
    delivery:{mode:'webhook',url:config.callback,secret:'whsec_'+randomBytes(32).toString('base64')}
  }},z.object({id:z.string().min(1)}))
  const id=randomUUID()
  const eventId=await command('submit',id)
  phase='event read'
  const read=await client.callTool({name:'read_event',arguments:{eventId}})
  check(JSON.parse(read.content[0].text).text==='Synthetic SDK input','read')
  console.log('PASS SDK request extension, synthetic subscription and read')
  const previous=tokens,session=transport.sessionId
  await client.close()
  await stop(true)
  now+=1000
  await start()
  check(issuer===d.origin,'origin changed')
  phase='stale session before rotation'
  check(session,'missing pre-crash session')
  const stale=await local(d.resource,{method:'POST',headers:{
    authorization:'Bearer '+previous.access_token,'mcp-session-id':session,
    'mcp-protocol-version':'2025-11-25',accept:'application/json, text/event-stream',
    'content-type':'application/json'
  },body:JSON.stringify({jsonrpc:'2.0',id:1,method:'ping'})})
  await stale.body?.cancel()
  check(stale.status===404,'stale session')
  console.log('PASS abnormal exit and old session 404 before refresh')
  phase='rotation'
  check(await authorize()==='AUTHORIZED'&&tokens.refresh_token!==previous.refresh_token,'rotate')
  check(await rejected(previous.access_token),'old access')
  await connect()
  check(session&&transport.sessionId&&session!==transport.sessionId,'session')
  phase='reply'
  const reply=await client.callTool({name:'reply_event',arguments:{eventId,text:'Synthetic SDK reply'}})
  check(JSON.parse(reply.content[0].text).accepted===true,'accepted')
  check(await command('answered',id),'answer')
  phase='expired access'
  await command('expire')
  check(await rejected(tokens.access_token),'expiry')
  await client.close()
  check(await authorize()==='AUTHORIZED','expired refresh')
  await connect()
  await client.ping()
  phase='revoke'
  await revoke()
  check(await rejected(tokens.access_token)&&await command('inactive'),'revoked')
  console.log('PASS abrupt host restart, SDK refresh, reply, expiry and revocation')
  await client.close()
  tokens=code=discovery=undefined
  phase='replay'
  check(await authorize()==='REDIRECT'&&code,'re-consent')
  check(await authorize({authorizationCode:code,iss:issuer})==='AUTHORIZED','new family')
  const spent=tokens.refresh_token
  check(await authorize()==='AUTHORIZED','refresh before replay')
  check(await form('/token',{grant_type:'refresh_token',resource:d.resource,refresh_token:spent})===400&&await rejected(tokens.access_token),'replay')
  console.log('PASS spent refresh replay revokes rotated access')
}
try{await run()}
catch(e){
  console.error('FAIL',phase,last,e.constructor.name)
  process.exitCode=1
}finally{
  try{await client?.close().catch(()=>{});await stop()}
  finally{rmSync(tmp,{recursive:true,force:true})}
}
