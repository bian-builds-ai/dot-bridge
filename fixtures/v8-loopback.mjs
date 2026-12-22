import {randomBytes} from 'node:crypto'
import {listenV8} from '../index.mjs'
import {fixture} from './v8-demo.mjs'

// Ephemeral synthetic grants only. Credentials never enter the URL or console.
export async function loopback(){
  const f=fixture()
  const tokens=new Map()
  function issue(grant){
    const token=randomBytes(32).toString('base64url')
    tokens.set(token,grant)
    return 'Bearer '+token
  }
  const authorization=issue(f.user)
  const listener=await listenV8({server:f.server,authenticate:key=>tokens.get(key)})
  const headers={authorization,accept:'application/json, text/event-stream','content-type':'application/json'}
  async function request(frame,{method='POST',path,extra={},body}={}){
    const options={method,headers:{...headers,...extra},redirect:'error',signal:AbortSignal.timeout(5000)}
    if(method==='POST')options.body=body??JSON.stringify(frame)
    const response=await fetch(path?new URL(path,listener.url):listener.url,options)
    const text=await response.text()
    return {status:response.status,headers:response.headers,data:text?JSON.parse(text):null}
  }
  let id=0
  const rpc=(method,params={},options)=>request({jsonrpc:'2.0',id:++id,method,params},options)
  const notify=(method,params={})=>request({jsonrpc:'2.0',method,params})
  async function init(ready=true,protocolVersion='2025-11-25'){
    const res=await rpc('initialize',{protocolVersion,capabilities:{},clientInfo:{name:'local-demo',version:'1'}})
    if(res.data?.result){
      headers['mcp-session-id']=res.headers.get('mcp-session-id')
      headers['mcp-protocol-version']=res.data.result.protocolVersion
      if(ready)await notify('notifications/initialized')
    }
    return res
  }
  return {f,listener,issue,headers,request,rpc,notify,init,
    async close(){await listener.close();tokens.clear();f.close()}}
}
