const discovery=new Set(['/.well-known/oauth-protected-resource/mcp','/.well-known/oauth-protected-resource',
  '/.well-known/oauth-authorization-server'])
const headers={'Referrer-Policy':'no-referrer','Pragma':'no-cache','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"}

function parse(text){
  if(/%(?![a-f0-9]{2})/i.test(text)||text.includes('\uFFFD'))return
  const p=Object.create(null)
  for(const [key,value] of new URLSearchParams(text)){
    if(!/^[a-z_]+$/.test(key)||Object.hasOwn(p,key)||!value||/[\x00-\x1f\x7f\uFFFD]/.test(value))return
    p[key]=value
  }
  return p
}

export async function oauthRequest(authority,req,res,send){
  const fail=(code=400)=>send(code,{error:'invalid_request'},headers)
  if(req.headers.authorization||req.headers['content-encoding'])return fail()
  if(req.method==='GET'){
    if(req.headers['transfer-encoding']||Number(req.headers['content-length']??0))return fail()
    if(discovery.has(req.url))return send(200,authority.metadata(req.url).data,headers)
    if(!req.url.startsWith('/authorize?'))return send(404)
    if(req.url.length>8192)return fail(414)
    const p=parse(req.url.slice(11))
    if(!p)return fail()
    const result=authority.authorize(p)
    return send(result.status,result.data,{...headers,...result.headers})
  }
  if(req.url!=='/token'&&req.url!=='/revoke')return send(404)
  if(req.method!=='POST')return send(405,undefined,{Allow:'POST'})
  if(!/^application\/x-www-form-urlencoded(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type']??''))return fail(415)
  if(Number(req.headers['content-length'])>8192)return fail(413)
  const chunks=[]
  let size=0
  for await(const chunk of req.iterator({destroyOnReturn:false})){
    size+=chunk.length
    if(size>8192)return fail(413)
    chunks.push(chunk)
  }
  if(res.destroyed)return
  const p=parse(Buffer.concat(chunks).toString('utf8'))
  if(!p)return fail()
  const result=req.url==='/token'?authority.token(p):authority.revoke(p)
  return send(result.status,result.data,headers)
}
