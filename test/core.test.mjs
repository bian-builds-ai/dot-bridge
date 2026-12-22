import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, readdirSync, rmdirSync, unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {policy} from '../src/engine.mjs'
import {Health} from '../src/health.mjs'
import {arm,resolveTicket} from '../src/recovery.mjs'
import {panelView} from '../src/interlock.mjs'
import {acquire,release} from '../src/lease.mjs'

function scratch(t){
  const path=mkdtempSync(join(tmpdir(),'bridge-test-'))
  t.after(()=>{
    for(const file of readdirSync(path))unlinkSync(join(path,file))
    rmdirSync(path)
  })
  return path
}
test('a follow-up question shortens the batch wait',()=>{
  const rows=[{queued:0,body:'hello'}]
  assert.equal(policy(rows,0).delay,2000)
  rows.push({queued:100,body:'ready?'})
  assert.deepEqual(policy(rows,450),{n:2,delay:0})
})
test('reading health does not extend an expired subscription',async()=>{
  let now=5
  const h=new Health(async()=>({state:'ready',expires:10000}),()=>now)
  await h.check(true)
  assert.equal(h.ready,true)
  now=10000
  assert.equal(h.ready,false)
})
test('delivery review requires a matching ticket and cannot be replayed',t=>{
  const dir=scratch(t)
  arm(dir)({stopReason:'review'})
  const state=()=>panelView({finished:true,state:'idle'},dir)
  const v=state()
  assert.equal(v.locked,true)
  assert.equal(resolveTicket(dir,v,'received','stale'),false)
  assert.equal(resolveTicket(dir,v,'received',v.ticket.id),true)
  assert.equal(resolveTicket(dir,v,'received',v.ticket.id),false)
  assert.equal(state().locked,undefined)
})
test('failed configuration creation leaves no lease',t=>{
  const dir=scratch(t),file=join(dir,'lease'),cfg=join(dir,'cfg')
  assert.throws(()=>acquire(file,join(dir,'missing','cfg'),'demo'),{code:'ENOENT'})
  assert.deepEqual(readdirSync(dir),[])
  acquire(file,cfg,'demo')
  release(file,cfg)
})
