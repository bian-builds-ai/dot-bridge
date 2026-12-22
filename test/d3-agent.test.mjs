import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fork,execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {mkdtempSync,readFileSync,readdirSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {EventEmitter,once} from 'node:events'
import {setTimeout as sleep} from 'node:timers/promises'
import {nonce,challenge} from '../fixtures/oauth-demo.mjs'
import {defaults,secret,fixture} from '../fixtures/v8-demo.mjs'
import {agentHost} from '../src/v8/agent.mjs'
import {startLocalAgent} from '../index.mjs'

function instance(t,action='init'){
  const root=mkdtempSync(join(tmpdir(),'local-d3-')),dir=join(root,'profile')
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:4}))
  execFileSync(process.execPath,[fileURLToPath(new URL('../v8-local.mjs',import.meta.url)),action,dir],
    {windowsHide:true,timeout:12000})
  return dir
}
async function platform(dir){
  const worker=fork(new URL('../fixtures/local-platform.mjs',import.meta.url),[dir],{windowsHide:true})
  const exit=once(worker,'exit'),messages=new EventEmitter()
  const wait=type=>once(messages,type,{signal:AbortSignal.timeout(8000)}).then(([x])=>x)
  worker.on('message',m=>messages.emit(m.type??'response',m))
  worker.once('exit',()=>messages.emit('response',{failed:true}))
  let info
  try{
    info=(await wait('response')).response
    assert.ok(info?.pid>0)
  }catch(e){worker.kill();throw e}
  return {info,wait,async call(request){
    const reply=wait('response')
    worker.send(request)
    const message=await reply
    if(message.failed)throw Error('rejected')
    return message.response
  },async stop(crash=false){
    if(crash){
      // Both PIDs belong exclusively to this test instance.
      process.kill(info.pid,'SIGKILL')
      worker.kill('SIGKILL')
    }else if(worker.connected)worker.send({op:'stop'})
    const [status,signal]=await exit
    if(crash){
      assert.ok(signal||status!==0)
      for(let i=0;i<100;i++){
        try{process.kill(info.pid,0)}catch{return}
        await sleep(20)
      }
      throw Error('service_still_alive')
    }
    assert.equal(status,0)
  }}
}
async function responder(p){
  const {url:resource,client:client_id,redirectUri:redirect_uri}=p.info,base=new URL(resource).origin
  const verifier=nonce(),state=nonce()
  const params={client_id,redirect_uri,resource,response_type:'code',code_challenge_method:'S256',
    code_challenge:challenge(verifier),scope:'discover subscribe read reply',state}
  const digest=createHash('sha256').update(JSON.stringify(Object.values(params))).digest('hex')
  await p.call({op:'approve',digest})
  const request=(path,options={})=>fetch(base+path,{...options,redirect:'manual',signal:AbortSignal.timeout(5000)})
  const login=await request('/authorize?'+new URLSearchParams(params))
  assert.equal(login.status,302)
  const cb=new URL(login.headers.get('location'))
  assert.ok(cb.origin+cb.pathname===redirect_uri&&cb.searchParams.get('state')===state&&cb.searchParams.get('iss')===base)
  const token=await request('/token',{method:'POST',body:new URLSearchParams({client_id,resource,
    grant_type:'authorization_code',code_verifier:verifier,code:cb.searchParams.get('code')})})
  assert.equal(token.status,200)
  const headers={accept:'application/json, text/event-stream','content-type':'application/json',
    authorization:'Bearer '+(await token.json()).access_token}
  let id=0
  async function rpc(method,params={},notification=false){
    const response=await request('/mcp',{method:'POST',headers,body:JSON.stringify({
      jsonrpc:'2.0',id:notification?undefined:++id,method,params})})
    assert.equal(response.status,notification?202:200)
    if(notification)return
    const frame=await response.json()
    assert.equal(frame.error,undefined)
    if(method==='initialize')headers['mcp-session-id']=response.headers.get('mcp-session-id')
    return frame.result
  }
  async function init(){
    delete headers['mcp-session-id']
    await rpc('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'lab',version:'1'}})
    await rpc('notifications/initialized',{},true)
  }
  await init()
  await rpc('events/subscribe',{name:'bridge.message',arguments:{route:defaults.route},ttlMs:null,
    delivery:{mode:'webhook',url:defaults.callback,secret:secret()}})
  return {init,async tool(name,args){
    return JSON.parse((await rpc('tools/call',{name,arguments:args})).content[0].text)
  }}
}
test('both processes lost after read and again after handoff: resume once, no blind redelivery', {timeout:45000},async t=>{
  const dir=instance(t)
  let p=await platform(dir)
  try{
    const restart=async()=>{
      const old=p
      p=null
      await old.stop(true)
      p=await platform(dir)
      assert.equal(p.info.url,old.info.url)
    }
    const dot=await responder(p)
    const id=randomUUID(),submit={op:'submit',id,source:'synthetic-1',text:'local synthetic input'}
    const event=p.wait('synthetic-event')
    assert.equal((await p.call(submit)).state,'pending')
    const {eventId}=await event
    assert.equal((await dot.tool('read_event',{eventId})).text,submit.text)
    await restart()
    assert.equal((await p.call({op:'status'})).head.phase,'awaiting_reply')
    await dot.init()
    assert.equal((await dot.tool('reply_event',{eventId,text:'private answer'})).accepted,true)
    await assert.rejects(p.call({op:'query',id}),/rejected/)
    await assert.rejects(p.call({op:'take',target:'other'}),/rejected/)
    assert.equal((await p.call({op:'take'})).answer,'private answer')
    await restart()
    assert.deepEqual(await p.call({op:'take'}),{state:'review',id})
    await assert.rejects(p.call(submit),/rejected/)
    await assert.rejects(p.call({op:'confirm',id:randomUUID(),receipt:'r1'}),/rejected/)
    const proof={op:'confirm',id,receipt:'receipt-1'}
    assert.equal((await p.call(proof)).state,'confirmed')
    assert.equal((await p.call(proof)).state,'confirmed')
    await assert.rejects(p.call({...proof,receipt:'r2'}),/rejected/)
    assert.equal((await p.call({op:'take'})).state,'empty')
    assert.equal((await p.call(submit)).state,'failed')
    assert.equal((await p.call({op:'status'})).busy,false)
  }finally{await p?.stop()}
})
test('local tunnel preflight only exposes OAuth metadata and protected MCP, no agent HTTP endpoints',t=>{
  const dir=instance(t)
  const script=fileURLToPath(new URL('../examples/d3-preflight.mjs',import.meta.url))
  assert.match(execFileSync(process.execPath,[script,dir],{encoding:'utf8',timeout:20000,windowsHide:true}),/^PASS private MCP/)
})
test('agent performs one startup check then zero idle polls; no agent privilege via bridge role',async t=>{
  const f=fixture()
  t.after(f.close)
  assert.throws(()=>f.server.agent(f.host,'status'),/denied/)
  const grant=f.issue(['agent','bridge','dispatch'])
  let calls=0
  const server={...f.server,agent(...a){calls++;return f.server.agent(...a)}}
  const host=agentHost({server,grant,config:f.config,notify:()=>{}})
  t.after(host.close)
  host.wake()
  await sleep(80)
  assert.equal(calls,1)
  await assert.rejects(host.call({op:'forget',id:randomUUID()}))
})
test('IPC close settles concurrent requests, rejects new work and permits restart',async t=>{
  const dir=instance(t)
  const agent=await startLocalAgent(dir)
  const pending=Promise.allSettled(Array.from({length:8},()=>agent.call({op:'status'})))
  const closing=agent.close()
  assert.equal(agent.close(),closing)
  await assert.rejects(agent.call({op:'status'}),/not_available/)
  for(const r of await pending){
    assert.equal(r.status,'rejected')
    assert.equal(r.reason.message,'service_closed')
  }
  assert.equal(await closing,0)
  const next=await startLocalAgent(dir)
  try{assert.equal(next.info.url,agent.info.url)}
  finally{await next.close()}
})
test('Windows current-user protected synthetic profile, corrupt storage fails closed',
  {skip:process.platform!=='win32',timeout:30000},async t=>{
    const dir=instance(t,'init-protected')
    assert.equal(readdirSync(dir).includes('synthetic.key'),false)
    const file=join(dir,'synthetic.dpapi'),data=readFileSync(file)
    assert.ok(data.length>32)
    const agent=await startLocalAgent(dir)
    try{assert.equal((await agent.call({op:'status'})).state,'inactive')}
    finally{assert.equal(await agent.close(),0)}
    data[20]^=1
    writeFileSync(file,data)
    await assert.rejects(startLocalAgent(dir),{message:'service_closed',code:'key_unavailable'})
  })
