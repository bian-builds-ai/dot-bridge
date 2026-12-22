import {randomBytes} from 'node:crypto'
import config from '../examples/v8-offline.json' with {type:'json'}
import {openV8} from '../index.mjs'

export const defaults=Object.freeze(config)
export const secret=()=>'whsec_'+randomBytes(32).toString('base64')
export function fixture({path=':memory:',key=randomBytes(32),clock=Date.now,settings={},wire,oauth,onChange}={}){
  const config={...defaults,...settings}
  const {issuer,audience,owner,client,route,callback}=config
  const grants=new Map()
  function issue(scopes,overrides={}){
    const handle=Symbol()
    grants.set(handle,{issuer,audience,subject:owner,client,route,scopes,expiresAt:clock()+86400000,...overrides})
    return handle
  }
  const user=issue(['discover','subscribe','read','reply'])
  const host=issue(['bridge']),worker=issue(['dispatch'])
  const delivery=issue(['delivery'])
  const frames=[]
  function deliver(frame){
    const data=JSON.parse(frame.body)
    frames.push(frame)
    if(wire)return wire(frame,data)
    return {status:200,challenge:data.challenge}
  }
  const server=openV8({path,key,clock,config,verify:g=>grants.get(g),deliver,oauth,onChange})
  const rpc=(method,params={},grant=user)=>server.rpc(grant,{jsonrpc:'2.0',id:1,method,params})
  const subscription=(s=secret())=>({name:'bridge.message',arguments:{route},
    delivery:{mode:'webhook',url:callback,secret:s}})
  const subscribe=(s,extra={})=>rpc('events/subscribe',{...subscription(s),...extra})
  const unsubscribe=()=>rpc('events/unsubscribe',{name:'bridge.message',arguments:{route},delivery:{mode:'webhook',url:callback}})
  const tool=(name,args,grant=user)=>rpc('tools/call',{name,arguments:args},grant)
  return {config,server,frames,issue,grants,user,worker,host,rpc,subscription,subscribe,unsubscribe,tool,
    dispatch:()=>server.dispatch(worker),...server.bridge(host),close:server.close,
    acknowledgeDelivery:proof=>server.acknowledgeDelivery(delivery,proof)}
}
