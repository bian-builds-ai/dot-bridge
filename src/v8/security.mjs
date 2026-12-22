import {createHmac,createCipheriv,createDecipheriv,hkdfSync,randomBytes,timingSafeEqual} from 'node:crypto'

export function requireThat(ok,message='invalid_request'){
  if(!ok)throw Error(message)
}
export function exact(obj,keys){
  requireThat(obj&&Object.getPrototypeOf(obj)===Object.prototype&&
    Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k)))
}
export function configFor(input){
  const keys=['owner','client','route','adapter','account','peer','issuer','audience','callback','eventTtlMs','reviewTtlMs','retentionMs','capacity']
  exact(input,keys)
  const c=Object.freeze({...input})
  for(const k of keys.slice(0,6))requireThat(typeof c[k]==='string'&&/^[a-zA-Z0-9_.:-]{1,128}$/.test(c[k]))
  requireThat(c.account!==c.peer)
  for(const k of ['issuer','audience','callback']){
    requireThat(typeof c[k]==='string'&&/^https:\/\/[a-z0-9-]+\.invalid\/[a-zA-Z0-9_-]+$/.test(c[k]))
  }
  for(const [k,min,max] of [['eventTtlMs',1000,240000],['reviewTtlMs',1000,86400000],['retentionMs',86400000,2592000000],['capacity',1,100000]]){
    requireThat(Number.isSafeInteger(c[k])&&c[k]>=min&&c[k]<=max)
  }
  return c
}

// Only verified, normalized claims from a trusted host. Never parse bearer tokens here.
export function checkGrant(c,claims,scope,now){
  requireThat(claims?.issuer===c.issuer&&claims.audience===c.audience&&
    claims.subject===c.owner&&claims.route===c.route&&claims.client===c.client&&
    Array.isArray(claims.scopes)&&claims.scopes.includes(scope)&&
    Number.isSafeInteger(claims.expiresAt)&&claims.expiresAt>now,'denied')
}

export function vault(key,c){
  requireThat(Buffer.isBuffer(key)&&key.length===32,'invalid_key')
  const context=JSON.stringify(['v8.1',c.owner,c.client,c.route,c.adapter,c.account,c.peer,c.issuer,c.audience,c.callback])
  const derive=label=>hkdfSync('sha256',key,Buffer.from(context),label,32)
  const enc=derive('payload'),mac=derive('index')
  return {
    digest:(...parts)=>createHmac('sha256',mac).update(JSON.stringify(parts)).digest('hex'),
    seal(label,data){
      const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',enc,iv)
      cipher.setAAD(Buffer.from(label))
      return Buffer.concat([iv,cipher.update(JSON.stringify(data),'utf8'),cipher.final(),cipher.getAuthTag()])
    },
    open(label,bytes){
      const cipher=createDecipheriv('aes-256-gcm',enc,bytes.slice(0,12))
      cipher.setAAD(Buffer.from(label))
      cipher.setAuthTag(bytes.slice(-16))
      return JSON.parse(Buffer.concat([cipher.update(bytes.slice(12,-16)),cipher.final()]).toString())
    }
  }
}
export function secretKey(value){
  requireThat(typeof value==='string'&&value.startsWith('whsec_')&&value.length<=94)
  const key=Buffer.from(value.slice(6),'base64')
  requireThat(key.length>=24&&key.length<=64&&'whsec_'+key.toString('base64')===value)
  return key
}
export function equalChallenge(actual,expected){
  return typeof actual==='string'&&actual.length===expected.length&&/^[a-f0-9]+$/.test(actual)&&
    timingSafeEqual(Buffer.from(actual),Buffer.from(expected))
}
export async function postMock(deliver,c,sub,id,data,now){
  const body=JSON.stringify(data),time=String(Math.floor(now/1000))
  const keys=[sub.secret]
  if(sub.previous&&now<sub.rotateUntil)keys.push(sub.previous)
  const signature=keys.map(k=>'v1,'+createHmac('sha256',secretKey(k)).update(id+'.'+time+'.'+body).digest('base64')).join(' ')
  const headers={'content-type':'application/json','webhook-id':id,'webhook-timestamp':time,
    'webhook-signature':signature,'X-MCP-Subscription-Id':sub.id}
  const controller=new AbortController()
  let timer
  try{
    const limit=new Promise(resolve=>{timer=setTimeout(()=>{resolve(null);controller.abort()},3000)})
    const res=await Promise.race([limit,deliver({url:sub.url??c.callback,method:'POST',headers,body,
      redirect:'error',signal:controller.signal})])
    if(!Number.isInteger(res?.status)||res.redirected)return null
    return {status:res.status,challenge:res.challenge}
  }catch{return null}
  finally{clearTimeout(timer)}
}
