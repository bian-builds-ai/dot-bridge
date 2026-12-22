import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {Readable} from 'node:stream'
import {randomUUID,createHmac} from 'node:crypto'
import {createWebhook,openV8,scheduleRenewal} from '../index.mjs'
import {fixture,defaults,secret} from '../fixtures/v8-demo.mjs'
import {randomBytes} from 'node:crypto'

const prefix='https://receiver.example.invalid/hooks/'
const url=prefix+'abc',address='93.184.216.34'
function mock(ips=[address]){
  const requests=[]
  let response=200
  const webhook=createWebhook(prefix,{resolve:async name=>{
    assert.equal(name,'receiver.example.invalid.')
    return ips
  },send:(options,cb)=>{
    const req=new EventEmitter()
    req.end=body=>{
      requests.push({options,body})
      const res=Readable.from([Buffer.from(response===999?'x'.repeat(8193):
        JSON.stringify({challenge:JSON.parse(body).challenge}))])
      res.statusCode=response
      cb(res)
    }
    return req
  }})
  return {requests,webhook,change:n=>response=n}
}
function deliver(m,path=url){
  return m.webhook.deliver({url:path,method:'POST',headers:{},body:'{}',signal:new AbortController().signal})
}
test('operator namespace rejects ambiguous URLs and sibling origins before DNS',async()=>{
  const m=mock()
  for(const p of ['http://a.test/','https://localhost:443/','https://127.0.0.1/','https://user@a.test/'])
    assert.throws(()=>createWebhook(p))
  for(const u of [prefix+'..',url+'?token=x',url+'#x',prefix+'%2f',prefix+'//x',prefix+'a\\b',
    'https://receiver.example.invalid.attacker.invalid/hooks/x','https://receiver.example.invalid/other/x']){
    await assert.rejects(deliver(m,u))
  }
  assert.equal(m.requests.length,0)
})
test('reject private, special, IPv6, empty and mixed DNS responses on every POST',async()=>{
  const ips=[address],m=mock(ips)
  await deliver(m)
  for(const ip of ['127.0.0.1','169.254.169.254','0.0.0.0','10.2.3.4','172.16.0.1','192.168.1.1',
    '100.64.0.1','192.0.2.1','198.18.0.1','224.1.1.1','::1','::ffff:127.0.0.1','invalid']){
    ips[1]=ip
    await assert.rejects(deliver(m))
  }
  ips.length=0
  await assert.rejects(deliver(m))
  assert.equal(m.requests.length,1)
})
test('HTTPS pins IP and TLS identity, refuses redirects, oversized and cancelled work',async()=>{
  const m=mock()
  m.change(302)
  assert.equal((await deliver(m)).status,400)
  const {options:o}=m.requests[0]
  assert.equal(o.hostname,address)
  assert.equal(o.headers.host,'receiver.example.invalid')
  assert.equal(o.servername,o.headers.host)
  assert.equal(o.rejectUnauthorized,true)
  assert.equal(o.path,'/hooks/abc')
  assert.equal(o.port,443)
  assert.equal(m.requests.length,1)
  m.change(999)
  await assert.rejects(deliver(m))
  await assert.rejects(m.webhook.deliver({url,method:'POST',body:'{}',signal:AbortSignal.abort()}))
  assert.equal(m.requests.length,2)
})
test('dynamic callback challenge, signed delivery, route binding and redirect rejection',async t=>{
  const m=mock(),key=secret()
  const server=openV8({path:':memory:',key:randomBytes(32),config:defaults,webhook:m.webhook,
    verify:()=>({...defaults,subject:defaults.owner,expiresAt:Date.now()+10000,scopes:['bridge','dispatch','subscribe']})})
  t.after(server.close)
  const subscribe=target=>server.rpc(null,{id:1,jsonrpc:'2.0',method:'events/subscribe',
    params:{name:'bridge.message',arguments:{route:defaults.route},delivery:{mode:'webhook',url:target,secret:key}}})
  m.change(307)
  assert.equal((await subscribe(url)).error.code,-32015)
  m.change(200)
  assert.ok((await subscribe(url)).result.id)
  assert.equal((await subscribe(url+'2')).error.code,-32001)
  assert.equal(m.requests.length,2)
  await server.bridge(null).call({op:'submit',id:randomUUID(),text:'private synthetic input'})
  assert.equal(await server.dispatch(null),'delivered')
  const {options:{headers:h,path},body}=m.requests.at(-1)
  assert.equal(path,'/hooks/abc')
  assert.ok(!body.includes('private synthetic input'))
  assert.equal(h['webhook-signature'],'v1,'+createHmac('sha256',Buffer.from(key.slice(6),'base64'))
    .update(h['webhook-id']+'.'+h['webhook-timestamp']+'.'+body).digest('base64'))
})
test('requested subscription lifetime defaults, caps and invalid values',async t=>{
  const f=fixture({clock:()=>1000})
  t.after(f.close)
  for(const [ttlMs,ms] of [[null,3600000],[undefined,3600000],[1,1],[86400001,86400000]]){
    const r=await f.subscribe(undefined,{ttlMs})
    assert.equal(Date.parse(r.result.refreshBefore),1000+ms)
  }
  for(const ttlMs of [0,-1,1.1,'12',false,Number.MAX_SAFE_INTEGER+1])
    assert.equal((await f.subscribe(undefined,{ttlMs})).error.code,-32602)
})
test('scheduled renewal retries once, rotates signing key, stops on changed identity',async t=>{
  let now=1000,next,tries=0
  const f=fixture({clock:()=>now})
  t.after(f.close)
  const initial=(await f.subscribe(undefined,{ttlMs:8000})).result
  const states=[]
  scheduleRenewal(initial,async()=>{
    if(++tries===1)throw Error('transient')
    if(tries===3)return {...initial,id:'changed'}
    return (await f.subscribe(secret(),{ttlMs:8000})).result
  },{clock:()=>now,monotonic:()=>now,notify:s=>states.push(s),
    schedule:(fn,ms)=>next={fn,ms},cancel:()=>{next=null}})
  for(const expected of [6000,500,6000]){
    assert.equal(next.ms,expected)
    now+=expected
    await next.fn()
  }
  assert.deepEqual(states,['retry','renewed','unavailable'])
  assert.equal(next,null)
  await f.call({op:'submit',id:randomUUID(),text:'rotate'})
  await f.dispatch()
  assert.equal(f.frames.at(-1).headers['webhook-signature'].split(' ').length,2)
})
test('expiry aborts a hung renewal; late results cannot rearm',async()=>{
  let next,finish,signal
  const initial={id:'a',refreshBefore:new Date(10000).toISOString()}
  scheduleRenewal(initial,s=>new Promise(r=>{signal=s;finish=r}),{
    clock:()=>0,monotonic:()=>0,schedule:fn=>next=fn,cancel:()=>{next=null}})
  const pending=next()
  next()
  assert.equal(signal.aborted,true)
  finish(initial)
  await pending
  assert.equal(next,null)
})
