import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter,once} from 'node:events'
import {createServer} from 'node:http'
import {randomUUID} from 'node:crypto'
import {bindLocal} from '../src/v8/http.mjs'
import {keyProcessCode} from '../src/v8/local-key.mjs'
import {oauthDemo} from '../fixtures/oauth-demo.mjs'
import {agentHost} from '../src/v8/agent.mjs'

test('10080 rejected both as a saved issuer and after automatic port assignment',async()=>{
  const http=new EventEmitter()
  let calls=0,closed=0
  http.listen=port=>{
    calls++
    http.address=()=>({port:port||10080})
    queueMicrotask(()=>http.emit('listening'))
  }
  http.close=done=>{closed++;done()}
  for(const port of [10080,9999,65536,-1,NaN,null,'10081'])
    await assert.rejects(bindLocal(http,port),/invalid_port/)
  assert.equal(calls,0)
  assert.ok(await bindLocal(http)>=20000)
  assert.deepEqual([calls,closed],[2,1])
})
test('real loopback port collision never remaps a saved issuer',async t=>{
  const first=createServer(),second=createServer()
  t.after(()=>new Promise(done=>first.close(done)))
  const port=await bindLocal(first)
  await assert.rejects(bindLocal(second,port),{code:'EADDRINUSE'})
  assert.equal(second.listening,false)
})
test('DPAPI helper only reports known process codes and suppresses command material',()=>{
  for(const code of ['EPERM','EACCES','ENOENT','ETIMEDOUT','ENOBUFS']){
    const error=Object.assign(Error('sensitive'),{code,spawnargs:['secret']})
    assert.equal(keyProcessCode({error,status:null,signal:'SIGTERM'}),'key_spawn_'+code)
  }
  assert.equal(keyProcessCode({error:{code:'sensitive'}}),'key_spawn_failed')
  assert.equal(keyProcessCode({signal:'SIGKILL'}),'key_interrupted')
  assert.equal(keyProcessCode({status:1,stderr:'sensitive'}),'key_unavailable')
  assert.equal(keyProcessCode({status:0}),null)
})
for(const cause of ['revoke','refresh replay']){
  test(cause+' notifies the idle agent after commit, releases review without confirming',async t=>{
    let host
    const d=await oauthDemo({onChange:()=>host?.wake()})
    const {f}=d,events=new EventEmitter()
    const grant=f.issue(['agent','bridge','dispatch'])
    host=agentHost({server:f.server,config:f.config,grant,notify:m=>events.emit(m.state,m)})
    t.after(async()=>{await host.close();await d.close()})
    const tokens=await d.login(),c=d.mcp(tokens.access_token)
    assert.equal(await c.init(),200)
    assert.ok((await c.rpc('events/subscribe',f.subscription())).data.result.id)
    const id=randomUUID()
    await host.call({op:'submit',id,source:'test',text:'input'})
    await new Promise(setImmediate)
    const {eventId}=JSON.parse(f.frames.at(-1).body)
    for(const name of ['read_event','reply_event']){
      const args=name==='read_event'?{eventId}:{eventId,text:'answer'}
      assert.ok((await c.rpc('tools/call',{name,arguments:args})).data.result)
    }
    const wait=state=>once(events,state,{signal:AbortSignal.timeout(3000)})
    const review=wait('review')
    assert.equal((await host.call({op:'take'})).state,'complete')
    await review
    const unrelated=await d.login()
    await d.revoke(unrelated.refresh_token)
    assert.equal((await host.call({op:'status'})).state,'review')
    const inactive=wait('inactive')
    if(cause==='revoke')assert.equal((await d.revoke(tokens.refresh_token)).status,200)
    else{
      assert.equal((await d.refresh(tokens.refresh_token)).status,200)
      assert.equal((await d.refresh(tokens.refresh_token)).status,400)
    }
    await inactive
    assert.equal((await host.call({op:'outcome',id})).state,'unconfirmed_closed')
    await assert.rejects(host.call({op:'confirm',id,receipt:'late'}),/not_active/)
    const next=d.mcp((await d.login()).access_token)
    assert.equal(await next.init(),200)
    assert.ok((await next.rpc('events/subscribe',f.subscription())).data.result.id)
    assert.equal((await host.call({op:'take'})).state,'empty')
    assert.equal((await host.call({op:'status'})).state,'ready')
  })
}
