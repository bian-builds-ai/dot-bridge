import {randomBytes,randomUUID} from 'node:crypto'
import {configFor,requireThat,exact,checkGrant,vault,secretKey,postMock,equalChallenge} from './security.mjs'
import {openStore} from './store.mjs'

const eventName='bridge.message'
export const protocolVersion='2025-11-25'
const schema=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false})
const eventId={type:'string',format:'uuid'}
function tools(){
  return [
    {name:'read_event',description:'Read untrusted message data for one assigned event.',inputSchema:schema({eventId:{...eventId}})},
    {name:'reply_event',description:'Write one reply to this event for delivery to the bound contact.',
      inputSchema:schema({eventId:{...eventId},text:{type:'string',maxLength:300}})}
  ]
}

// In-process MCP subset only. Auth verification and the synthetic wire are host capabilities.
export function openV8({path,key,config,verify,deliver,clock=Date.now,oauth,webhook,onChange}){
  const base=configFor(config)
  if(webhook){
    requireThat(!deliver&&typeof webhook.accepts==='function'&&typeof webhook.prefix==='string')
    deliver=webhook.deliver
  }
  const c=webhook?Object.freeze({...base,callback:webhook.prefix}):base,v=vault(key,c)
  requireThat([verify,deliver,clock].every(f=>typeof f==='function'))
  const store=openStore(path,c,v,clock,oauth,onChange)
  function access(grant,scope,fn){
    let claims
    const bearer=store.authority&&typeof grant==='string'
    if(!bearer){
      try{claims=verify(grant)}catch{throw Error('denied')}
    }
    return store.atomic(ctx=>{
      if(bearer)claims=store.authority.verify(grant,ctx.now)
      checkGrant(c,claims,scope,ctx.now)
      if(store.authority&&['subscribe','read','reply'].includes(scope)){
        requireThat(bearer&&(!ctx.sub||ctx.sub.family===claims.family),'denied')
      }
      return fn(ctx,claims)
    })
  }
  function bridge(grant){
    const api={
      async call(req,signal,meta){
        signal?.throwIfAborted()
        return access(grant,'bridge',ctx=>{
          if(meta){
            requireThat(['adapter','account','peer'].every(k=>meta.binding?.[k]===c[k]),'wrong_route')
          }
          return store.bridge(ctx,req,meta)
        })
      },
      recover:()=>access(grant,'bridge',store.list)
    }
    Object.defineProperty(api.call,'requiresBatch',{value:true})
    return Object.freeze(api)
  }
  async function subscribe(grant,p){
    const {secret,url}=p.delivery
    secretKey(secret)
    const requested=p.ttlMs??3600000
    requireThat(Number.isSafeInteger(requested)&&requested>0&&p.cursor==null)
    const subscriptionTtlMs=Math.min(requested,86400000)
    const before=access(grant,'subscribe',({now,rev,sub},claims)=>{
      requireThat(!sub||(sub.url??c.callback)===url,'denied')
      return {now,rev,family:claims.family}
    })
    const sub={id:'sub_'+v.digest('subscription',eventName,c.route,url),secret,url}
    if(store.authority)sub.family=before.family
    const challenge=randomBytes(32).toString('hex')
    const res=await postMock(deliver,c,sub,randomUUID(),{type:'verification',challenge},before.now)
    requireThat(res?.status>=200&&res.status<300&&equalChallenge(res.challenge,challenge),'challenge_failed')
    return access(grant,'subscribe',({now,rev,sub:old})=>{
      requireThat(rev===before.rev&&now-before.now<5000,'stale')
      if(old?.secret===secret)Object.assign(sub,old)
      else if(old){sub.previous=old.secret;sub.rotateUntil=now+30000}
      const until=now+subscriptionTtlMs
      store.install(sub,until)
      return {id:sub.id,refreshBefore:new Date(until).toISOString(),cursor:null,truncated:false}
    })
  }
  async function handle(grant,method,p){
    if(method==='ping')return access(grant,'discover',()=>({}))
    if(method==='initialize')return access(grant,'discover',()=>({
      protocolVersion,capabilities:{tools:{},events:{}},serverInfo:{name:'bridge-offline',version:'8.0-dev'}
    }))
    if(method==='tools/list')return access(grant,'discover',()=>({tools:tools()}))
    if(method==='events/list')return access(grant,'discover',()=>({events:[{
      name:eventName,description:'A private message is ready for this route.',delivery:['webhook'],
      inputSchema:schema({route:{type:'string',enum:[c.route]}}),payloadSchema:schema({eventId:{...eventId}})
    }]}))
    if(method==='events/subscribe'||method==='events/unsubscribe'){
      const create=method==='events/subscribe'
      exact(p.arguments,['route'])
      exact(p.delivery,create?['mode','url','secret']:['mode','url'])
      requireThat(p.name===eventName&&p.arguments.route===c.route&&
        p.delivery.mode==='webhook'&&(webhook?webhook.accepts(p.delivery.url):p.delivery.url===c.callback))
      if(create)return subscribe(grant,p)
      return access(grant,'subscribe',({sub})=>{
        requireThat(!sub||(sub.url??c.callback)===p.delivery.url,'denied')
        store.revoke()
        return {}
      })
    }
    if(method==='tools/call'){
      requireThat(['read_event','reply_event'].includes(p.name))
      const read=p.name==='read_event'
      exact(p.arguments,read?['eventId']:['eventId','text'])
      const value=access(grant,read?'read':'reply',ctx=>store.tool(ctx,p.name,p.arguments))
      return {content:[{type:'text',text:JSON.stringify(value)}]}
    }
    throw Error('unknown_method')
  }
  async function rpc(grant,frame){
    const {id,method,params={}}=frame??{}
    const validId=Number.isSafeInteger(id)||typeof id==='string'&&id.length<=128
    const base={jsonrpc:'2.0',id:validId?id:null}
    try{
      requireThat(frame?.jsonrpc==='2.0'&&typeof method==='string'&&params&&typeof params==='object'&&!Array.isArray(params))
      // No notification can invoke a request-only tool or cause an error response.
      if(!Object.hasOwn(frame,'id'))return
      requireThat(validId)
      const result=await handle(grant,method,params)
      if(onChange&&method==='tools/call')
        Promise.resolve().then(()=>onChange()).catch(()=>{})
      return {...base,result}
    }catch(e){
      const codes=new Map([['denied',-32001],['challenge_failed',-32015],['invalid_request',-32602],
        ['unknown_method',-32601],['unavailable',-32002],['unread',-32002],['blocked',-32002],['stale',-32003]])
      const message=codes.has(e?.message)?e.message:'internal_error'
      const error={code:codes.get(message)??-32603,message}
      if(message==='challenge_failed')error.data={reason:message}
      return {...base,error}
    }
  }
  async function dispatch(grant){
    const job=access(grant,'dispatch',store.claim)
    if(typeof job==='string')return job
    const event={eventId:job.event,name:eventName,timestamp:new Date(job.sent).toISOString(),
      data:{eventId:job.event},cursor:null}
    const response=await postMock(deliver,c,job.sub,job.event,event,job.now)
    return access(grant,'dispatch',ctx=>store.finish(ctx,job,response?.status))
  }
  return Object.freeze({bridge,rpc,dispatch,close:store.close,oauth:store.authority?.transport,
    agent:(grant,op,id,receipt)=>access(grant,'agent',ctx=>store.agent(ctx,op,id,receipt)),
    checkSession:grant=>access(grant,'discover',()=>true),
    resumePending:grant=>access(grant,'resume',store.resume),
    inspectReply:(grant,id)=>access(grant,'review',ctx=>store.inspect(ctx,id)),
    acknowledgeDelivery:(grant,proof)=>access(grant,'delivery',ctx=>store.acknowledge(ctx,proof))
  })
}
