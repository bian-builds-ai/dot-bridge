// Black-box client. Uses only the advertised HTTP surface and a trusted consent channel.
import {createHash,randomBytes} from 'node:crypto'

const version='2025-11-25'
const hash=s=>createHash('sha256').update(s)
const nonce=()=>randomBytes(32).toString('base64url')
function check(value){if(!value)throw Error('unexpected_response')}

export async function probe({url,client,redirectUri},approve,restart){
  check(/^http:\/\/127\.0\.0\.1:\d{5}\/mcp$/.test(url))
  const origin=new URL(url).origin
  async function request(endpoint,status,options={}){
    check(new URL(endpoint).origin===origin)
    const r=await fetch(endpoint,{...options,redirect:'manual',signal:AbortSignal.timeout(4000)})
    check(r.status===status)
    const text=await r.text()
    return {headers:r.headers,data:text?JSON.parse(text):null}
  }
  let session,token,id=0
  async function rpc(method,params={},status=200){
    const notify=method.startsWith('notifications/')
    const frame={jsonrpc:'2.0',method,params}
    if(!notify)frame.id=++id
    const headers={accept:'application/json, text/event-stream','content-type':'application/json'}
    if(token)headers.authorization='Bearer '+token
    if(session)Object.assign(headers,{'Mcp-Session-Id':session,'MCP-Protocol-Version':version})
    const r=await request(url,status,{headers,method:'POST',body:JSON.stringify(frame)})
    if(status===200)check(r.data?.jsonrpc==='2.0'&&r.data.id===id&&r.data.result)
    return r
  }
  const challenge=(await rpc('ping',{},401)).headers.get('www-authenticate')
  const meta=/resource_metadata="([^"]+)"/.exec(challenge)?.[1]
  check(meta===origin+'/.well-known/oauth-protected-resource/mcp')
  const info=(await request(meta,200)).data
  check(info.resource===url&&info.authorization_servers[0]===origin&&info.scopes_supported.includes('discover'))
  const as=(await request(info.authorization_servers[0]+'/.well-known/oauth-authorization-server',200)).data
  check(as.issuer===origin&&as.code_challenge_methods_supported.includes('S256'))
  for(const [name,path] of [['authorization','authorize'],['token','token'],['revocation','revoke']]){
    check(as[name+'_endpoint']===origin+'/'+path)
  }
  const verifier=nonce(),state=nonce()
  const params={client_id:client,redirect_uri:redirectUri,resource:url,response_type:'code',
    code_challenge_method:'S256',code_challenge:hash(verifier).digest('base64url'),scope:'discover',state}
  async function authorize(){
    const r=await request(as.authorization_endpoint+'?'+new URLSearchParams(params),302)
    const u=new URL(r.headers.get('location')),q=u.searchParams
    check(u.origin+u.pathname===redirectUri&&!u.hash&&q.get('state')===state&&q.get('iss')===origin)
    return q
  }
  check((await authorize()).get('error')==='access_denied')
  await approve(hash(JSON.stringify(Object.values(params))).digest('hex'))
  const q=await authorize()
  check(q.has('code')&&!q.has('error'))
  check((await authorize()).get('error')==='access_denied')
  const post=async(endpoint,fields)=>(await request(endpoint,200,{
    method:'POST',body:new URLSearchParams({client_id:client,...fields})})).data
  const first=await post(as.token_endpoint,{resource:url,grant_type:'authorization_code',
    code:q.get('code'),code_verifier:verifier})
  async function initialize(credentials){
    session=null
    check(credentials.scope==='discover'&&credentials.token_type==='Bearer'&&credentials.access_token)
    token=credentials.access_token
    const r=await rpc('initialize',{protocolVersion:version,capabilities:{},clientInfo:{name:'synthetic',version:'1'}})
    session=r.headers.get('mcp-session-id')
    check(session&&r.data.result.protocolVersion===version)
    await rpc('notifications/initialized',{},202)
    const tools=(await rpc('tools/list')).data.result.tools
    check(tools.some(t=>t.name==='read_event')&&tools.some(t=>t.name==='reply_event'))
    check((await rpc('events/list')).data.result.events[0].name==='bridge.message')
    const denied=await rpc('tools/call',{name:'read_event',arguments:{eventId:crypto.randomUUID()}},403)
    check(denied.headers.get('www-authenticate').includes('insufficient_scope'))
  }
  await initialize(first)
  await restart()
  await rpc('ping',{},404)
  const next=await post(as.token_endpoint,{resource:url,grant_type:'refresh_token',refresh_token:first.refresh_token})
  await rpc('ping',{},401)
  await initialize(next)
  await post(as.revocation_endpoint,{token:next.refresh_token})
  await rpc('ping',{},401)
}
