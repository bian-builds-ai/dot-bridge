import {randomBytes,createHash} from 'node:crypto'
import {fixture} from './v8-demo.mjs'
import {listenV8} from '../index.mjs'

export const nonce=()=>randomBytes(32).toString('base64url')
export const challenge=verifier=>createHash('sha256').update(verifier,'ascii').digest('base64url')
export const redirectUri='http://127.0.0.1:9876/callback'

// Synthetic client captures the redirect locally. Never follow a Location with secrets.
export async function oauthDemo(options={}){
  let expected
  function consent(p){
    if(!expected||!Object.keys(expected).every(k=>expected[k]===p[k]))return false
    expected=null
    return true
  }
  const f=fixture({...options,oauth:{redirectUri,consent,...options.oauth}})
  let listener
  try{listener=await listenV8({server:f.server})}
  catch(e){f.close();throw e}
  const resource=listener.url,origin=new URL(resource).origin,client_id=f.config.client
  async function http(path,options={}){
    const url=new URL(path,origin)
    if(url.origin!==origin)throw Error('wrong_origin')
    const res=await fetch(url,{...options,signal:AbortSignal.timeout(5000),redirect:'manual'})
    const text=await res.text()
    return {status:res.status,headers:res.headers,data:text?JSON.parse(text):null}
  }
  const post=(path,p)=>http(path,{method:'POST',body:new URLSearchParams(p)})
  const authorize=p=>http('/authorize?'+new URLSearchParams(p))
  const approve=p=>{expected={...p}}
  function client(scope='discover subscribe read reply'){
    const verifier=nonce()
    const params={client_id,resource,redirect_uri:redirectUri,response_type:'code',scope,
      state:nonce(),code_challenge_method:'S256',code_challenge:challenge(verifier)}
    return {verifier,params}
  }
  async function code(scope){
    const {verifier,params}=client(scope)
    approve(params)
    const response=await authorize(params)
    if(response.status!==302)throw Error('authorization_failed')
    const url=new URL(response.headers.get('location'))
    const q=url.searchParams
    if(url.origin+url.pathname!==redirectUri||q.get('state')!==params.state||
      q.get('iss')!==origin||!q.has('code'))throw Error('invalid_redirect')
    return {client_id,resource,redirect_uri:redirectUri,grant_type:'authorization_code',code:q.get('code'),code_verifier:verifier}
  }
  const exchange=p=>post('/token',p)
  async function login(scope){
    const res=await exchange(await code(scope))
    if(res.status!==200)throw Error('exchange_failed')
    return res.data
  }
  const refresh=(token,extra={})=>exchange({client_id,resource,grant_type:'refresh_token',refresh_token:token,...extra})
  const revoke=token=>post('/revoke',{client_id,token})
  function mcp(token){
    const headers={accept:'application/json, text/event-stream','content-type':'application/json'}
    if(token)headers.authorization='Bearer '+token
    let id=0
    const rpc=(method,params={},notification=false)=>http('/mcp',{method:'POST',headers,
      body:JSON.stringify({jsonrpc:'2.0',id:notification?undefined:++id,method,params})})
    async function init(){
      const res=await rpc('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'synthetic',version:'1'}})
      if(res.data?.result){
        headers['mcp-session-id']=res.headers.get('mcp-session-id')
        headers['mcp-protocol-version']=res.data.result.protocolVersion
        if((await rpc('notifications/initialized',{},true)).status!==202)throw Error('session_failed')
      }
      return res.status
    }
    return {headers,rpc,init}
  }
  return {f,listener,origin,resource,client_id,http,post,client,approve,authorize,code,exchange,login,refresh,revoke,mcp,
    async close(){await listener.close();f.close()}}
}
