import {Agent,request} from 'node:https'
import {resolve4} from 'node:dns/promises'
import {isIPv4} from 'node:net'
import {checkServerIdentity} from 'node:tls'
import {requireThat} from './security.mjs'

// Strict IPv4-only profile. No AAAA fallback, proxy, redirects or pooled sockets.
function publicAddress(ip){
  if(!isIPv4(ip))return false
  const [a,b,c]=ip.split('.').map(Number)
  return !(a===0||a===10||a===127||a>=224||
    a===100&&b>=64&&b<=127||a===169&&b===254||a===172&&b>=16&&b<=31||
    a===192&&(b===168||b===0&&(c===0||c===2)||b===88&&c===99)||
    a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113)
}

// The operator pins one trusted origin and path namespace. Neither comes from MCP.
export function createWebhook(prefix,{resolve=resolve4,send=request}={}){
  requireThat(typeof prefix==='string'&&prefix.length<=1024&&
    /^https:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[A-Za-z0-9_-]+)*\/$/.test(prefix))
  const {hostname}=new URL(prefix)
  function accepts(url){
    return typeof url==='string'&&url.startsWith(prefix)&&url.length<=2048&&
      /^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(url.slice(prefix.length))
  }
  async function deliver({url,method,headers,body,signal}){
    requireThat(accepts(url)&&method==='POST'&&typeof body==='string')
    signal.throwIfAborted()
    const addresses=await resolve(hostname+'.')
    signal.throwIfAborted()
    requireThat(addresses.length>0&&addresses.every(publicAddress))
    const agent=new Agent({keepAlive:false,maxCachedSessions:0})
    try{
      return await new Promise((resolve,reject)=>{
        const fail=()=>reject(Error('callback_failed'))
        const req=send({agent,protocol:'https:',hostname:addresses[0],family:4,port:443,
          servername:hostname,rejectUnauthorized:true,minVersion:'TLSv1.2',
          checkServerIdentity:(_,cert)=>checkServerIdentity(hostname,cert),
          method,path:new URL(url).pathname,signal,maxHeaderSize:8192,
          headers:{...headers,host:hostname,connection:'close','content-length':Buffer.byteLength(body)}
        },res=>{
          const status=res.statusCode
          res.on('error',fail)
          if(status>=300&&status<400){res.destroy();return resolve({status:400})}
          const data=[]
          let bytes=0
          res.on('data',chunk=>{
            bytes+=chunk.length
            if(bytes>8192){fail();res.destroy()}
            else data.push(chunk)
          })
          res.on('end',()=>{
            let challenge
            if(bytes&&status>=200&&status<300){
              try{challenge=JSON.parse(Buffer.concat(data).toString('utf8'))?.challenge}catch{}
            }
            resolve({status,challenge})
          })
        })
        req.on('error',fail)
        req.end(body)
      })
    }finally{agent.destroy()}
  }
  return Object.freeze({prefix,accepts,deliver})
}
