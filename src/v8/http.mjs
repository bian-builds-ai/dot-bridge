import {createServer} from 'node:http'
import {randomInt,randomUUID} from 'node:crypto'
import {once} from 'node:events'

import {protocolVersion as version} from './server.mjs'
import {oauthRequest} from './oauth-http.mjs'
const maxBytes=65536
// WHATWG Fetch §2.9: 10080 is also blocked above our low-port cutoff.
const usable=port=>Number.isInteger(port)&&port>=10000&&port<=65535&&port!==10080
// A saved port is part of the issuer identity. Never silently change it.
export async function bindLocal(http,saved=0){
  if(saved!==0&&!usable(saved))throw Error('invalid_port')
  for(let i=0;i<12;i++){
    const port=saved||(i===0?0:randomInt(20000,60000))
    try{
      http.listen(port,'127.0.0.1')
      await once(http,'listening')
    }catch(e){
      if(!saved&&['EADDRINUSE','EACCES'].includes(e.code))continue
      throw e
    }
    if(usable(http.address().port))return http.address().port
    await new Promise(resolve=>http.close(resolve))
  }
  throw Error('no_loopback_port')
}
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const validId=v=>Number.isSafeInteger(v)||typeof v==='string'&&v.length<=128
const error=(code,message,id=null)=>({jsonrpc:'2.0',id,error:{code,message}})
function accepts(value){
  const types=(value??'').toLowerCase().split(',').flatMap(part=>{
    const [type,...params]=part.trim().split(';')
    if(params.some(p=>/^\s*q\s*=/.test(p)&&!(Number(p.split('=')[1])>0)))return []
    return [type.trim()]
  })
  return types.includes('application/json')&&types.includes('text/event-stream')
}
async function readFrame(req){
  const chunks=[]
  let size=0
  for await(const chunk of req.iterator({destroyOnReturn:false})){
    size+=chunk.length
    if(size>maxBytes)return {status:413}
    chunks.push(chunk)
  }
  try{
    const text=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))
    return {frame:JSON.parse(text)}
  }catch{return {status:400,body:error(-32700,'Parse error')}}
}

// Stateful Streamable HTTP, JSON responses only. Never accepts a bind host or port.
export async function listenV8({server,authenticate}){
  const oauth=server?.oauth
  if(oauth){
    if(authenticate!==undefined)throw Error('multiple_authenticators')
    authenticate=oauth.authenticate
  }
  if(typeof server?.rpc!=='function'||typeof server.checkSession!=='function'||
     typeof authenticate!=='function')throw Error('invalid_driver')
  const sessions=new Map(),running=new Set()
  let origin,closing
  function prune(){
    const now=performance.now()
    for(const [id,s] of sessions)if(s.expires<=now)sessions.delete(id)
  }
  async function handle(req,res){
    const h=req.headers
    function send(code,data,headers={}){
      if(res.destroyed||res.writableEnded)return
      if(!req.complete){res.setHeader('Connection','close');req.resume()}
      res.writeHead(code,{
        'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
        ...(data===undefined?{}:{'Content-Type':'application/json; charset=utf-8'}),...headers
      })
      res.end(data===undefined?undefined:JSON.stringify(data))
    }
    if(closing)return send(503)
    for(const name of ['host','origin','authorization','content-type','mcp-session-id','mcp-protocol-version']){
      if(req.headersDistinct[name]?.length>1)return send(400)
    }
    if('http://'+h.host!==origin||h.origin!==undefined&&h.origin!==origin)return send(403)
    if(req.url!=='/mcp')return oauth?oauthRequest(oauth,req,res,send):send(404)
    if(!['POST','DELETE'].includes(req.method))return send(405,undefined,{Allow:'POST, DELETE'})
    const challenge=oauth?'Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource/mcp", scope="discover"':'Bearer realm="v8-loopback"'
    const denied=()=>send(401,undefined,{'WWW-Authenticate':challenge})
    const token=/^Bearer +([A-Za-z0-9._~+/-]{1,2048}={0,2})$/i.exec(h.authorization??'')?.[1]
    if(!token)return denied()
    function resolveGrant(){
      try{
        const grant=authenticate(token)
        if(typeof grant?.then==='function'){Promise.resolve(grant).catch(()=>{});return null}
        if(grant!=null&&server.checkSession(grant)===true)return grant
      }catch{}
      return null
    }
    const grant=resolveGrant()
    if(grant===null)return denied()
    const sid=h['mcp-session-id'],protocol=h['mcp-protocol-version']
    if(protocol!==undefined&&protocol!==version)return send(400)
    prune()
    const s=sessions.get(sid)
    if(sid!==undefined&&(!s||s.grant!==grant))return send(404)
    if(req.method==='DELETE'){
      if(!s||h['transfer-encoding']||Number(h['content-length']??0)!==0)return send(400)
      sessions.delete(sid)
      return send(204)
    }
    if(!accepts(h.accept))return send(406)
    if(!/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(h['content-type']??'')||
       (h['content-encoding']??'identity')!=='identity')return send(415)
    if(Number(h['content-length'])>maxBytes)return send(413)
    const {frame,status,body}=await readFrame(req)
    if(status)return send(status,body)
    if(closing||res.destroyed)return send(503)
    if(resolveGrant()!==grant)return denied()
    prune()
    if(s&&sessions.get(sid)!==s)return send(404)
    if(!object(frame)||frame.jsonrpc!=='2.0')return send(400,error(-32600,'Invalid Request'))
    const {id,method,params}=frame
    const hasId=Object.hasOwn(frame,'id')
    const response=Object.hasOwn(frame,'result')||Object.hasOwn(frame,'error')
    if(response){
      // This profile issues no server requests. Accept valid responses without executing anything.
      if(!s||!s.ready||!validId(id)||method!==undefined||params!==undefined||
        Object.hasOwn(frame,'result')===Object.hasOwn(frame,'error')||
        (frame.error!==undefined&&(!Number.isInteger(frame.error?.code)||typeof frame.error?.message!=='string')))
        return send(400)
      return send(202)
    }
    if(typeof method!=='string'||!method||(hasId&&!validId(id))||
       (params!==undefined&&!object(params)))return send(400,error(-32600,'Invalid Request'))
    if(method==='initialize'&&hasId){
      if(s)return send(400)
      if(typeof params?.protocolVersion!=='string'||!params.protocolVersion||
         !object(params.capabilities)||typeof params.clientInfo?.name!=='string'||
         typeof params.clientInfo?.version!=='string')return send(200,error(-32602,'Invalid params',id))
      const result=await server.rpc(grant,frame)
      if(!result?.result)return send(200,result)
      if(oauth&&sessions.size>=32){
        for(const id of oauth.invalidSessions(sessions))sessions.delete(id)
      }
      if(sessions.size>=32)return send(429)
      const key=randomUUID()
      sessions.set(key,{grant,ready:false,expires:performance.now()+600000})
      return send(200,result,{'Mcp-Session-Id':key})
    }
    if(!s)return send(400)
    s.expires=performance.now()+600000
    if(!hasId){
      if(method==='notifications/initialized')s.ready=true
      return send(202)
    }
    if(!s.ready&&method!=='ping')return send(200,error(-32002,'Not initialized',id))
    const reply=await server.rpc(grant,frame)
    if(oauth&&reply?.error?.code===-32001){
      if(resolveGrant()!==grant)return denied()
      const required=method==='tools/call'?(params?.name==='read_event'?'read':'reply'):'subscribe'
      return send(403,reply,{'WWW-Authenticate':challenge.replace('"discover"','"discover '+required+'"')+', error="insufficient_scope"'})
    }
    return send(200,reply)
  }
  const http=createServer({maxHeaderSize:16384,headersTimeout:5000,requestTimeout:10000,
    connectionsCheckingInterval:1000,keepAliveTimeout:2000},(req,res)=>{
    const task=handle(req,res).catch(()=>{
      if(!res.headersSent&&!res.destroyed)res.writeHead(500,{Connection:'close'}).end()
      else res.destroy()
    })
    running.add(task)
    task.finally(()=>running.delete(task))
  })
  http.maxConnections=64
  http.on('checkContinue',(_req,res)=>res.writeHead(417,{Connection:'close'}).end())
  const port=await bindLocal(http,oauth?.port)
  try{if(oauth)oauth.bind(port)}
  catch(e){await new Promise(resolve=>http.close(resolve));throw e}
  origin='http://127.0.0.1:'+port
  function close(){
    if(!closing){
      closing=new Promise(resolve=>{
        http.close(resolve)
        http.closeAllConnections()
      }).then(async()=>{
        await Promise.allSettled([...running])
        sessions.clear()
      })
    }
    return closing
  }
  return Object.freeze({url:origin+'/mcp',close})
}
