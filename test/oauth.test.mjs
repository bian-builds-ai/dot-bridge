import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,readdirSync,readFileSync,unlinkSync,rmdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {oauthDemo,nonce,redirectUri} from '../fixtures/oauth-demo.mjs'
import {fixture} from '../fixtures/v8-demo.mjs'
import {listenV8} from '../index.mjs'

async function setup(t,options={}){
  const d=await oauthDemo(options)
  t.after(()=>d.close())
  return d
}
function disk(t){
  const dir=mkdtempSync(join(tmpdir(),'oauth-v8-'))
  const options={path:join(dir,'queue.sqlite'),key:randomBytes(32)}
  const clients=[]
  t.after(async()=>{
    for(const c of clients)await c.close()
    for(const name of readdirSync(dir))unlinkSync(join(dir,name))
    rmdirSync(dir)
  })
  return {dir,options,async open(){
    const c=await oauthDemo(options)
    clients.push(c)
    return c
  }}
}
async function authorized(d,scope){
  const tokens=await d.login(scope),c=d.mcp(tokens.access_token)
  assert.equal(await c.init(),200)
  return {...c,...tokens}
}
async function subscribe(d,c){
  const response=await c.rpc('events/subscribe',d.f.subscription())
  assert.ok(response.data?.result?.id)
}
const status=d=>d.f.call({op:'status'})
const submit=d=>d.f.call({op:'submit',id:randomUUID(),text:'sample'})
const event=d=>JSON.parse(d.f.frames.at(-1).body).eventId
const read=(c,eventId)=>c.rpc('tools/call',{name:'read_event',arguments:{eventId}})

test('discovery from MCP challenge matches the bound resource and issuer',async t=>{
  const d=await setup(t)
  const result=await d.mcp().rpc('ping')
  assert.equal(result.status,401)
  const url=/resource_metadata="([^"]+)"/.exec(result.headers.get('www-authenticate'))[1]
  const info=(await d.http(url)).data
  assert.equal(info.resource,d.resource)
  assert.deepEqual(info.authorization_servers,[d.origin])
  assert.deepEqual((await d.http('/.well-known/oauth-protected-resource')).data,info)
  const as=(await d.http('/.well-known/oauth-authorization-server')).data
  assert.equal(as.issuer,d.origin)
  assert.equal(as.authorization_response_iss_parameter_supported,true)
  assert.equal(as.token_endpoint,d.origin+'/token')
  assert.deepEqual(as.code_challenge_methods_supported,['S256'])
  assert.deepEqual(as.grant_types_supported,['authorization_code','refresh_token'])
  assert.deepEqual(info.scopes_supported,['discover','subscribe','read','reply'])
  await assert.rejects(listenV8({server:d.f.server,authenticate:()=>d.f.user}),/multiple_authenticators/)
})
test('authorization is denied unless the host approves the exact synthetic transaction',async t=>{
  const d=await setup(t)
  const {params}=d.client()
  for(let i=0;i<3;i++){
    if(i===1)d.approve(params)
    const res=await d.authorize(params)
    assert.equal(res.status,302)
    const u=new URL(res.headers.get('location'))
    assert.equal(u.origin+u.pathname,redirectUri)
    assert.equal(u.searchParams.get('state'),params.state)
    assert.equal(u.searchParams.get('iss'),d.origin)
    assert.equal(u.searchParams.has('code'),i===1)
    if(i!==1)assert.equal(u.searchParams.get('error'),'access_denied')
    assert.equal(res.headers.get('referrer-policy'),'no-referrer')
  }
})
test('authorization errors redirect only to a trusted callback with valid state',async t=>{
  const d=await setup(t)
  for(const change of [{client_id:'other'},{response_type:'token'},{redirect_uri:redirectUri+'?extra'},
    {resource:d.origin+'/other'},{scope:'discover bridge'},{scope:'discover discover'},
    {scope:'read'},{code_challenge_method:'plain'},{code_challenge:'short'},{state:'short'},{owner:'other'}]){
    const p={...d.client().params,...change}
    d.approve(p)
    const res=await d.authorize(p)
    if(change.client_id||change.redirect_uri||change.state){
      assert.equal(res.status,400)
      assert.equal(res.headers.has('location'),false)
    }else{
      assert.equal(res.status,302)
      const url=new URL(res.headers.get('location')),q=url.searchParams
      assert.equal(url.origin+url.pathname,redirectUri)
      assert.equal(q.get('state'),p.state)
      assert.equal(q.get('iss'),d.origin)
      assert.equal(q.has('code'),false)
      assert.equal(q.get('error'),change.response_type?'unsupported_response_type':
        change.scope?'invalid_scope':change.resource?'invalid_target':'invalid_request')
    }
  }
  assert.equal((await d.http('/authorize?state=x&state=y')).status,400)
})
test('token route enforces form encoding, size, origin, uniqueness and no query strings',async t=>{
  const d=await setup(t)
  const form=body=>({method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body})
  assert.equal((await d.http('/token',{method:'POST',body:'x'})).status,415)
  for(const body of ['x=y&x=z','x=%GG','__proto__=a','x=%00']){
    assert.equal((await d.http('/token',form(body))).status,400)
  }
  assert.equal((await d.http('/token',form('x='.padEnd(8200,'x')))).status,413)
  assert.equal((await d.http('/token?code=x',form('x=y'))).status,404)
  assert.equal((await d.http('/.well-known/oauth-authorization-server',{headers:{origin:'https://other.invalid'}})).status,403)
})
test('authorization code bound to client, S256 verifier and resource',async t=>{
  const d=await setup(t),p=await d.code()
  for(const delta of [{code_verifier:nonce()},{code_verifier:'short'},{code:nonce()},
    {resource:d.origin},{client_id:'other'},{redirect_uri:redirectUri+'2'},{grant_type:'password'}]){
    const res=await d.exchange({...p,...delta})
    assert.equal(res.status,400)
    assert.ok(!JSON.stringify(res.data).includes(p.code))
  }
  const result=await d.exchange(p)
  assert.equal(result.status,200)
  assert.equal(result.headers.get('cache-control'),'no-store')
  assert.equal(result.data.expires_in,300)
  assert.equal(result.data.token_type,'Bearer')
  assert.equal(await d.mcp(result.data.refresh_token).init(),401)
  assert.equal(await d.mcp(p.code).init(),401)
})
test('authorization code reuse revokes its issued family',async t=>{
  const d=await setup(t),p=await d.code()
  const [a,b]=await Promise.all([d.exchange(p),d.exchange(p)])
  assert.deepEqual([a.status,b.status].sort(),[200,400])
  const issued=[a,b].find(x=>x.status===200).data
  assert.equal(await d.mcp(issued.access_token).init(),401)
  assert.equal((await d.refresh(issued.refresh_token)).status,400)
})
test('expiration and clock rollback cannot revive codes or tokens',async t=>{
  let now=1000000
  const d=await setup(t,{clock:()=>now})
  const p=await d.code()
  now+=60000
  assert.equal((await d.exchange(p)).data.error,'invalid_grant')
  const c=await authorized(d)
  now+=300000
  assert.equal((await c.rpc('ping')).status,401)
  now-=200000
  assert.equal((await c.rpc('ping')).status,401)
  const next=(await d.refresh(c.refresh_token)).data
  assert.equal(await d.mcp(next.access_token).init(),200)
  now+=86400000
  assert.equal((await d.refresh(next.refresh_token)).status,400)
  assert.equal(await d.mcp(next.access_token).init(),401)
})
test('scope challenges do not enable host permissions or privilege escalation',async t=>{
  const d=await setup(t),c=await authorized(d,'discover')
  const sub=await c.rpc('events/subscribe',d.f.subscription())
  assert.equal(sub.status,403)
  assert.match(sub.headers.get('www-authenticate'),/insufficient_scope/)
  assert.equal(d.f.frames.length,0)
  assert.equal((await d.refresh(c.refresh_token,{scope:'discover subscribe'})).data.error,'invalid_scope')
  const grant=d.f.server.oauth.authenticate(c.access_token)
  await assert.rejects(d.f.server.bridge(grant).call({op:'status'}),/denied/)
  assert.throws(()=>d.f.server.resumePending(grant),/denied/)
  assert.throws(()=>d.f.server.acknowledgeDelivery(grant,{}),/denied/)
  assert.equal((await d.f.subscribe()).error.message,'denied')
})
test('unrelated grants cannot take over a subscription or recover its event',async t=>{
  const d=await setup(t),a=await authorized(d),b=await authorized(d)
  await subscribe(d,a)
  await submit(d)
  await d.f.dispatch()
  assert.equal((await read(b,event(d))).status,403)
  assert.equal((await b.rpc('events/subscribe',d.f.subscription())).status,403)
  await d.revoke(b.access_token)
  assert.equal((await read(a,event(d))).status,200)
  assert.equal((await status(d)).state,'ready')
})
test('rotation replaces access, keeps subscription, detects refresh replay and clears events',async t=>{
  const d=await setup(t),a=await authorized(d)
  await subscribe(d,a)
  const q=await submit(d)
  await d.f.dispatch()
  const rotated=(await d.refresh(a.refresh_token)).data
  assert.equal((await a.rpc('ping')).status,401)
  const c=d.mcp(rotated.access_token)
  assert.equal(await c.init(),200)
  assert.ok((await read(c,event(d))).data.result)
  assert.equal((await d.refresh(a.refresh_token)).data.error,'invalid_grant')
  assert.equal((await c.rpc('ping')).status,401)
  assert.equal((await d.refresh(rotated.refresh_token)).status,400)
  assert.equal((await status(d)).state,'inactive')
  assert.equal((await d.f.call({op:'query',id:q.id})).state,'failed')
})
test('simultaneous refresh produces one rotation then revokes the family',async t=>{
  const d=await setup(t),c=await authorized(d)
  const out=await Promise.all([d.refresh(c.refresh_token),d.refresh(c.refresh_token)])
  assert.deepEqual(out.map(x=>x.status).sort(),[200,400])
  const issued=out.find(x=>x.status===200).data
  assert.equal((await d.refresh(issued.refresh_token)).status,400)
})
for(const kind of ['access_token','refresh_token'])test('explicit revocation of '+kind+' is idempotent',async t=>{
  const d=await setup(t),c=await authorized(d)
  await subscribe(d,c)
  for(const value of [nonce(),c[kind],c[kind]])assert.equal((await d.revoke(value)).status,200)
  assert.equal((await c.rpc('tools/list')).status,401)
  assert.equal((await d.refresh(c.refresh_token)).status,400)
  assert.equal((await status(d)).state,'inactive')
})
test('revocation during signed challenge prevents stale activation',async t=>{
  const gate=Promise.withResolvers(),started=Promise.withResolvers()
  const d=await setup(t,{wire:async(_,data)=>{
    started.resolve()
    await gate.promise
    return {status:200,challenge:data.challenge}
  }})
  const c=await authorized(d)
  const task=c.rpc('events/subscribe',d.f.subscription())
  await started.promise
  await d.revoke(c.refresh_token)
  gate.resolve()
  assert.equal((await task).status,401)
  assert.equal((await status(d)).state,'inactive')
})
test('SQLite restart preserves issuer, code, token and subscription but not HTTP sessions',async t=>{
  const store=disk(t),d=await store.open()
  const p=await d.code(),c=await authorized(d)
  await subscribe(d,c)
  await d.close()
  assert.throws(()=>fixture(store.options),/oauth_required/)
  assert.throws(()=>fixture({...store.options,oauth:{redirectUri:redirectUri+'2',consent:()=>false}}),/wrong_authority/)
  const g=await store.open()
  assert.equal(d.resource,g.resource)
  assert.equal((await g.http('/mcp',{method:'POST',headers:c.headers,body:'{}'})).status,404)
  const previous=g.mcp(c.access_token)
  assert.equal(await previous.init(),200)
  assert.equal((await status(g)).state,'ready')
  assert.equal((await g.exchange(p)).status,200)
  const rotated=(await g.refresh(c.refresh_token)).data
  await g.close()
  const h=await store.open()
  assert.equal(await h.mcp(rotated.access_token).init(),200)
  assert.equal((await h.refresh(c.refresh_token)).status,400)
  await h.close()
  for(const name of readdirSync(store.dir)){
    const bytes=readFileSync(join(store.dir,name))
    for(const raw of [p.code,p.code_verifier,c.access_token,c.refresh_token,rotated.access_token,rotated.refresh_token]){
      assert.equal(bytes.includes(Buffer.from(raw)),false)
    }
  }
})
test('SQLite failure halfway through issuance and rotation rolls back both',async t=>{
  const store=disk(t),d=await store.open(),p=await d.code()
  const db=new DatabaseSync(store.options.path)
  const fail=()=>db.exec("CREATE TRIGGER stop_insert BEFORE INSERT ON oauth_tokens WHEN NEW.kind='refresh' BEGIN SELECT RAISE(ABORT,'injected'); END")
  const restore=()=>db.exec('DROP TRIGGER stop_insert')
  try{
    fail()
    assert.equal((await d.exchange(p)).status,500)
    restore()
    const issued=await d.exchange(p)
    assert.equal(issued.status,200)
    fail()
    assert.equal((await d.refresh(issued.data.refresh_token)).status,500)
    assert.equal(await d.mcp(issued.data.access_token).init(),200)
    restore()
    assert.equal((await d.refresh(issued.data.refresh_token)).status,200)
  }finally{db.close()}
})

test('rotated grants release obsolete sessions even before idle expiry',async t=>{
  const d=await setup(t)
  let tokens=await d.login()
  for(let i=0;i<34;i++){
    assert.equal(await d.mcp(tokens.access_token).init(),200)
    tokens=(await d.refresh(tokens.refresh_token)).data
  }
})
test('family expiry releases the subscription even without an MCP request',async t=>{
  let now=1000
  const d=await setup(t,{clock:()=>now})
  const a=await authorized(d)
  now+=60000
  await a.rpc('events/subscribe',{...d.f.subscription(),ttlMs:86400000})
  assert.equal((await status(d)).state,'ready')
  now+=86400000-60000
  await assert.rejects(status(d),/denied/)
  const freshHost=d.f.server.bridge(d.f.issue(['bridge']))
  assert.equal((await freshHost.call({op:'status'})).state,'inactive')
  await assert.rejects(freshHost.call({op:'submit',id:randomUUID(),text:'test'}),/not_active/)
})
test('old refresh token from an unrelated store cannot rotate or revoke this one',async t=>{
  const a=await setup(t),b=await setup(t)
  const first=await authorized(a),second=await authorized(b)
  assert.equal(await b.mcp(first.access_token).init(),401)
  assert.equal((await b.refresh(first.refresh_token)).status,400)
  assert.equal((await b.revoke(first.refresh_token)).status,200)
  assert.equal((await second.rpc('ping')).status,200)
  assert.equal((await first.rpc('ping')).status,200)
})
test('missing redirect match, unapproved async consent and arbitrary identity claims fail closed',async t=>{
  assert.throws(()=>fixture({oauth:{redirectUri:'https://other.invalid/login',consent:()=>true}}),/invalid_oauth/)
  const d=await setup(t,{oauth:{consent:async()=>true}})
  const p=d.client().params
  const result=await d.authorize(p)
  assert.equal(new URL(result.headers.get('location')).searchParams.get('error'),'access_denied')
  const denied=await d.authorize({...p,subject:'other'})
  assert.equal(new URL(denied.headers.get('location')).searchParams.get('error'),'invalid_request')
})
test('OAuth event over HTTP survives one refresh then explicit revocation erases it',async t=>{
  const d=await setup(t),a=await authorized(d)
  await subscribe(d,a)
  const q=await submit(d)
  await d.f.dispatch()
  const eventId=event(d)
  assert.ok((await read(a,eventId)).data.result)
  const b=(await d.refresh(a.refresh_token)).data
  const c=d.mcp(b.access_token)
  assert.equal(await c.init(),200)
  const answer=await c.rpc('tools/call',{name:'reply_event',arguments:{eventId,text:'test reply'}})
  assert.ok(answer.data.result)
  const req={op:'query',id:q.id}
  assert.equal((await d.f.call(req)).answer,'test reply')
  await d.revoke(b.refresh_token)
  assert.equal((await d.f.call(req)).state,'failed')
})
test('new process can redeem the original code once on the same issuer',async t=>{
  const store=disk(t),d=await store.open()
  const params=await d.code()
  await d.close()
  const program=`
    import {readFileSync} from 'node:fs'
    import {oauthDemo} from ${JSON.stringify(new URL('../fixtures/oauth-demo.mjs',import.meta.url).href)}
    const {params,path,key}=JSON.parse(readFileSync(0,'utf8'))
    const d=await oauthDemo({path,key:Buffer.from(key,'hex')})
    try{
      const result=await d.exchange(params)
      if(result.status!==200||await d.mcp(result.data.access_token).init()!==200)throw Error('restart_failed')
    }finally{await d.close()}
  `
  execFileSync(process.execPath,['--input-type=module','-e',program],{timeout:12000,
    input:JSON.stringify({params,path:store.options.path,key:store.options.key.toString('hex')})})
  const next=await store.open()
  assert.equal((await next.exchange(params)).data.error,'invalid_grant')
})
