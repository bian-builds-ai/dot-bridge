import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {randomBytes} from 'node:crypto'
import {spawnSync,spawn} from 'node:child_process'
import {initialize} from '../src/v8/local-init.mjs'
import {existsSync,renameSync,mkdtempSync,readFileSync,writeFileSync,rmSync,unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {oauthDemo,nonce} from '../fixtures/oauth-demo.mjs'
import {probe} from '../examples/v8-client.mjs'

const cli=fileURLToPath(new URL('../v8-local.mjs',import.meta.url))
const check=fileURLToPath(new URL('../examples/v8-probe.mjs',import.meta.url))
function run(args,status=0){
  const r=spawnSync(process.execPath,args,{encoding:'utf8',timeout:30000,windowsHide:true})
  if(r.error)throw r.error
  assert.equal(r.status,status,r.stderr||('signal: '+r.signal))
  return r.stdout
}
function state(t){
  const tmp=mkdtempSync(join(tmpdir(),'v8-c3-'))
  t.after(()=>rmSync(tmp,{recursive:true,force:true}))
  const dir=join(tmp,'instance')
  assert.equal(run([cli,'init',dir]).trim(),'initialized')
  return dir
}

test('interrupted initialization rolls back owned files and allows a fresh retry',t=>{
  const tmp=mkdtempSync(join(tmpdir(),'v8-init-'))
  t.after(()=>rmSync(tmp,{recursive:true,force:true}))
  const dir=join(tmp,'new')
  for(const count of [0,1,2,3]){
    assert.throws(()=>initialize(dir,create=>{
      for(const name of ['synthetic.key','settings.json','queue.sqlite'].slice(0,count))create(name,'test')
      throw Error('disk_full')
    }),/disk_full/)
    assert.equal(existsSync(dir),false)
  }
  run([cli,'init',dir])
})
test('rollback preserves a substituted key and reports an incomplete instance',t=>{
  const tmp=mkdtempSync(join(tmpdir(),'v8-init-'))
  t.after(()=>rmSync(tmp,{recursive:true,force:true}))
  const dir=join(tmp,'new'),key=join(dir,'synthetic.key')
  assert.throws(()=>initialize(dir,create=>{
    create('synthetic.key','old')
    renameSync(key,join(dir,'moved'))
    writeFileSync(key,'other')
    throw Error('interrupted')
  }),/partial_instance/)
  assert.equal(readFileSync(key,'utf8'),'other')
  assert.ok(existsSync(join(dir,'.initializing')))
})
test('untracked files keep the rollback marker and are never removed',t=>{
  const tmp=mkdtempSync(join(tmpdir(),'v8-init-'))
  t.after(()=>rmSync(tmp,{recursive:true,force:true}))
  const dir=join(tmp,'new')
  assert.throws(()=>initialize(dir,create=>{
    create('synthetic.key','test')
    writeFileSync(join(dir,'extra'),'keep')
    throw Error('interrupted')
  }),/partial_instance/)
  assert.equal(readFileSync(join(dir,'extra'),'utf8'),'keep')
  assert.equal(existsSync(join(dir,'synthetic.key')),false)
  assert.ok(existsSync(join(dir,'.initializing')))
})
test('unfinished marker blocks even an otherwise valid instance',t=>{
  const dir=state(t)
  writeFileSync(join(dir,'.initializing'),'pending')
  run([cli,'serve',dir],1)
})
test('grant type omitted vs unsupported, neither consumes code',async t=>{
  const d=await oauthDemo()
  t.after(()=>d.close())
  const p=await d.code(),{grant_type,...missing}=p
  assert.equal((await d.exchange(missing)).data.error,'invalid_request')
  assert.equal((await d.exchange({...p,grant_type:'other'})).data.error,'unsupported_grant_type')
  assert.equal((await d.exchange(p)).status,200)
})
test('post-expiry code replay needs valid PKCE and revokes only the original family',async t=>{
  let now=1000000
  const d=await oauthDemo({clock:()=>now})
  t.after(()=>d.close())
  const p=await d.code(),first=(await d.exchange(p)).data,other=await d.login()
  now+=61000
  assert.equal((await d.exchange({...p,code_verifier:nonce()})).status,400)
  const next=(await d.refresh(first.refresh_token)).data
  assert.equal(await d.mcp(next.access_token).init(),200)
  assert.equal((await d.exchange(p)).data.error,'invalid_grant')
  assert.equal(await d.mcp(next.access_token).init(),401)
  assert.equal((await d.refresh(next.refresh_token)).status,400)
  assert.equal(await d.mcp(other.access_token).init(),200)
})
test('spent code survives database restart until family removal, unused code expires',async t=>{
  const tmp=mkdtempSync(join(tmpdir(),'v8-marker-'))
  t.after(()=>rmSync(tmp,{recursive:true,force:true}))
  let now=1000000
  const options={path:join(tmp,'test.sqlite'),key:randomBytes(32),clock:()=>now}
  const d=await oauthDemo(options)
  let spent,unused,issued
  try{
    spent=await d.code()
    unused=await d.code()
    issued=(await d.exchange(spent)).data
  }finally{await d.close()}
  now+=61000
  const restarted=await oauthDemo(options)
  try{
    assert.equal((await restarted.exchange(unused)).data.error,'invalid_grant')
    assert.equal(await restarted.mcp(issued.access_token).init(),200)
    assert.equal((await restarted.exchange(spent)).data.error,'invalid_grant')
    assert.equal(await restarted.mcp(issued.access_token).init(),401)
    await restarted.f.call({op:'status'})
  }finally{await restarted.close()}
  const db=new DatabaseSync(options.path,{readOnly:true})
  try{assert.equal(db.prepare('SELECT count(*) n FROM oauth_codes').get().n,0)}
  finally{db.close()}
})
test('independent process discovers, rotates across restart, revokes, and can run again',t=>{
  const dir=state(t)
  for(let i=0;i<2;i++)assert.equal(run([check,dir]).trim(),'PASS discovery PKCE MCP scopes restart refresh revocation')
})
test('no overwrite, wrong key, corrupt config or lost database never bootstrap a new service',t=>{
  const dir=state(t),key=join(dir,'synthetic.key'),config=join(dir,'settings.json')
  const original=readFileSync(key),settings=readFileSync(config)
  run([cli,'init',dir],1)
  assert.ok(original.equals(readFileSync(key)))
  writeFileSync(key,randomBytes(32))
  run([cli,'serve',dir],1)
  writeFileSync(key,original)
  writeFileSync(config,'{"host":"0.0.0.0"}')
  run([cli,'serve',dir],1)
  writeFileSync(config,settings)
  unlinkSync(join(dir,'queue.sqlite'))
  run([cli,'serve',dir],1)
})
test('port collision fails closed, abrupt exit preserves issuer, EOF stops', {timeout:20000},async t=>{
  const dir=state(t)
  let url
  for(let i=0;i<2;i++){
    const proc=spawn(process.execPath,[cli,'serve',dir],{windowsHide:true})
    t.after(()=>{if(proc.exitCode===null&&!proc.signalCode)proc.kill()})
    const exit=once(proc,'close')
    const input=createInterface({input:proc.stdout})
    const [line]=await Promise.race([once(input,'line'),exit.then(()=>{throw Error('early_exit')})])
    const ready=JSON.parse(line)
    if(!i){
      url=ready.url
      run([cli,'serve',dir],1)
      proc.kill()
      await exit
    }else{
      assert.equal(ready.url,url)
      proc.stdin.end()
      assert.equal((await exit)[0],0)
    }
  }
})
test('probe refuses non-loopback endpoints before any HTTP call',async()=>{
  await assert.rejects(probe({url:'https://example.invalid/mcp'}),/unexpected_response/)
})
