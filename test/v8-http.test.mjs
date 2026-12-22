import test from 'node:test'
import assert from 'node:assert/strict'
import {request as httpRequest} from 'node:http'
import {randomUUID} from 'node:crypto'
import {loopback} from '../fixtures/v8-loopback.mjs'
import {EventEmitter} from 'node:events'
import {bindLocal} from '../src/v8/http.mjs'

test('loopback skips a Fetch-restricted port and retries a collision',async()=>{
  const http=new EventEmitter()
  let attempts=0,closed=0
  http.listen=(port,host)=>{
    assert.equal(host,'127.0.0.1')
    attempts++
    http.address=()=>({port:port||6667})
    queueMicrotask(()=>attempts===2?http.emit('error',{code:'EADDRINUSE'}):http.emit('listening'))
  }
  http.close=cb=>{closed++;cb()}
  assert.ok(await bindLocal(http)>=10000)
  assert.deepEqual([attempts,closed],[3,1])
})

async function setup(t,ready=true){
  const c=await loopback()
  t.after(()=>c.close())
  if(ready)assert.equal((await c.init()).status,200)
  return c
}
const ping={jsonrpc:'2.0',id:0,method:'ping'}
const raw=(c,headers,body)=>new Promise((resolve,reject)=>{
  const req=httpRequest(c.listener.url,{method:'POST',headers:{...c.headers,...headers},timeout:4000},res=>{
    res.resume()
    res.on('end',()=>resolve(res.statusCode))
  })
  req.on('timeout',()=>req.destroy(Error('timeout')))
  req.on('error',reject)
  req.end(body??JSON.stringify(ping))
})

test('loopback only, version negotiation, session lifecycle and ping',async t=>{
  const c=await setup(t,false)
  assert.match(c.listener.url,/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
  assert.equal((await c.rpc('tools/list')).status,400)
  const res=await c.init(false,'2025-03-26')
  assert.equal(res.data.result.protocolVersion,'2025-11-25')
  assert.ok(res.headers.get('mcp-session-id'))
  assert.equal(res.headers.get('cache-control'),'no-store')
  assert.equal((await c.rpc('tools/list')).data.error.code,-32002)
  assert.deepEqual((await c.request(ping)).data.result,{})
  const notice=await c.notify('notifications/initialized')
  assert.deepEqual([notice.status,notice.data],[202,null])
  assert.equal((await c.rpc('tools/list')).data.result.tools.length,2)
  assert.equal((await c.rpc('events/list')).data.result.events[0].name,'bridge.message')
  assert.equal((await c.request(null,{method:'DELETE'})).status,204)
  assert.equal((await c.request(ping)).status,404)
})
test('invalid initialize cannot issue sessions and active sessions cannot be reinitialized',async t=>{
  const c=await setup(t,false)
  const bad=await c.rpc('initialize',{})
  assert.equal(bad.data.error.code,-32602)
  assert.equal(bad.headers.get('mcp-session-id'),null)
  await c.init()
  assert.equal((await c.init()).status,400)
  delete c.headers['mcp-protocol-version']
  assert.equal((await c.request(ping)).status,200)
})
test('MCP method and endpoint restrictions, no SSE stream',async t=>{
  const c=await setup(t)
  for(const method of ['GET','PUT','OPTIONS']){
    const res=await c.request(null,{method})
    assert.equal(res.status,405)
    assert.equal(res.headers.get('allow'),'POST, DELETE')
  }
  for(const path of ['/','/mcp?test=1','/bridge','/mcp/'])assert.equal((await c.request(ping,{path})).status,404)
})
test('host, origin and duplicate authorization checks',async t=>{
  const c=await setup(t)
  assert.equal(await raw(c,{host:'foreign.invalid'}),403)
  assert.equal(await raw(c,{origin:'null'}),403)
  assert.equal(await raw(c,{origin:'https://foreign.invalid'}),403)
  assert.equal(await raw(c,{origin:new URL(c.listener.url).origin}),200)
  assert.equal(await raw(c,{authorization:[c.headers.authorization,c.headers.authorization]}),400)
})
test('tokens are verified on each request, sessions do not substitute for authorization',async t=>{
  const c=await setup(t)
  for(const authorization of ['','Basic x','Bearer invalid',c.issue(c.f.worker)]){
    const res=await c.request(ping,{extra:{authorization}})
    assert.equal(res.status,401)
    assert.match(res.headers.get('www-authenticate'),/^Bearer /)
    assert.equal(res.data,null)
  }
  c.f.grants.delete(c.f.user)
  assert.equal((await c.request(ping)).status,401)
  assert.equal((await c.notify('notifications/initialized')).status,401)
})
test('another grant cannot borrow or close a session',async t=>{
  const c=await setup(t)
  const extra={authorization:c.issue(c.f.issue(['discover']))}
  assert.equal((await c.request(ping,{extra})).status,404)
  assert.equal((await c.request(null,{method:'DELETE',extra})).status,404)
  assert.equal((await c.request(ping)).status,200)
})
test('session limits and termination release capacity',async t=>{
  const c=await setup(t,false)
  const first={...c.headers}
  for(let i=0;i<32;i++){
    c.headers['mcp-session-id']&&delete c.headers['mcp-session-id']
    assert.equal((await c.init(false)).status,200)
    if(!i)Object.assign(first,c.headers)
  }
  delete c.headers['mcp-session-id']
  assert.equal((await c.init(false)).status,429)
  assert.equal((await c.request(null,{method:'DELETE',extra:first})).status,204)
  assert.equal((await c.init()).status,200)
})
test('MCP version and media type checks',async t=>{
  const c=await setup(t)
  for(const [extra,status] of [
    [{'mcp-protocol-version':'unknown'},400],
    [{'content-type':'text/plain'},415],
    [{'content-encoding':'gzip'},415],
    [{accept:'application/json'},406],
    [{accept:'text/event-stream, application/json;q=0'},406],
    [{'content-type':'application/json; charset=utf-8'},200]
  ])assert.equal((await c.request(ping,{extra})).status,status)
})
test('malformed JSON and invalid frames fail without dispatch',async t=>{
  const c=await setup(t)
  for(const body of ['{','',Buffer.from([0xff])]){
    const res=await c.request(null,{body})
    assert.equal(res.status,400)
    assert.equal(res.data.error.code,-32700)
  }
  for(const frame of [[ping],{},null,{...ping,id:null},{...ping,jsonrpc:'1.0'},{...ping,result:{}}]){
    assert.equal((await c.request(frame)).status,400)
  }
  assert.equal((await c.rpc('bridge/forget')).data.error.code,-32601)
  assert.equal((await c.request({...ping,id:'hello'})).data.id,'hello')
})
test('declared and chunked oversized requests rejected without consuming session',async t=>{
  const c=await setup(t)
  const body=' '.repeat(65537)
  assert.equal((await c.request(null,{body})).status,413)
  assert.equal(await raw(c,{'transfer-encoding':'chunked'},body),413)
  assert.equal((await c.request(ping)).status,200)
})
test('notifications and client responses are empty 202, no implicit writes',async t=>{
  const c=await setup(t)
  for(const frame of [
    {jsonrpc:'2.0',method:'events/subscribe',params:c.f.subscription()},
    {jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:3}},
    {jsonrpc:'2.0',id:1,result:{}},
    {jsonrpc:'2.0',id:2,error:{code:-32603,message:'error'}}
  ]){
    const res=await c.request(frame)
    assert.deepEqual([res.status,res.data],[202,null])
  }
  assert.equal(c.f.frames.length,0)
})
test('real HTTP subscription, refresh, read, reply and revoke use offline signed callback',async t=>{
  const c=await setup(t),f=c.f
  const sub=f.subscription()
  const id=(await c.rpc('events/subscribe',sub)).data.result.id
  assert.equal((await c.rpc('events/subscribe',f.subscription())).data.result.id,id)
  const requestId=randomUUID()
  await f.call({op:'submit',id:requestId,text:'sample text'})
  assert.equal(await f.dispatch(),'delivered')
  const {eventId}=JSON.parse(f.frames.at(-1).body)
  const call=(name,args)=>c.rpc('tools/call',{name,arguments:{eventId,...args}})
  assert.equal((await call('reply_event',{text:'early'})).data.error.message,'unread')
  const read=await call('read_event')
  assert.equal(JSON.parse(read.data.result.content[0].text).text,'sample text')
  const answers=await Promise.all(['one','two'].map(text=>call('reply_event',{text})))
  assert.equal(answers.filter(r=>r.data.result).length,1)
  assert.equal((await f.call({op:'query',id:requestId})).state,'complete')
  delete sub.delivery.secret
  assert.deepEqual((await c.rpc('events/unsubscribe',sub)).data.result,{})
  assert.equal((await f.call({op:'status'})).state,'inactive')
})
test('session deletion leaves subscription intact and restricted tool scopes still apply',async t=>{
  const c=await setup(t)
  await c.rpc('events/subscribe',c.f.subscription())
  await c.request(null,{method:'DELETE'})
  delete c.headers['mcp-session-id']
  c.headers.authorization=c.issue(c.f.issue(['discover']))
  await c.init()
  const res=await c.rpc('events/subscribe',c.f.subscription())
  assert.equal(res.data.error.message,'denied')
  assert.equal((await c.f.call({op:'status'})).state,'ready')
})
test('shutdown is idempotent and releases listener',async t=>{
  const c=await setup(t)
  const stopping=c.listener.close()
  assert.equal(c.listener.close(),stopping)
  await stopping
  await assert.rejects(c.request(ping))
})

test('idle session expires without invalidating the grant',async t=>{
  const c=await setup(t)
  const later=performance.now()+601000
  const mock=t.mock.method(performance,'now',()=>later)
  try{assert.equal(await raw(c,{}),404)}
  finally{mock.mock.restore()}
  delete c.headers['mcp-session-id']
  assert.equal((await c.init()).status,200)
})
test('grant revoked during upload never reaches subscription handler',async t=>{
  const c=await setup(t)
  const frame={jsonrpc:'2.0',id:8,method:'events/subscribe',params:c.f.subscription()}
  const body=JSON.stringify(frame)
  // Revoke the synthetic grant immediately after the initial header check.
  const grants=c.f.grants,original=grants.get.bind(grants)
  t.mock.method(grants,'get',key=>{
    const value=original(key)
    grants.delete(key)
    return value
  })
  assert.equal(await raw(c,{'transfer-encoding':'chunked'},body),401)
  assert.equal(c.f.frames.length,0)
})
