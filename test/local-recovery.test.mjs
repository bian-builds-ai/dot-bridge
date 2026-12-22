import test from 'node:test'
import assert from 'node:assert/strict'
import {controller} from '../sites/controller.mjs'

function fixture(){
 const f={state:'denied',marker:null,clears:0,pairs:0}
 const d={
  async status(){
   if(['denied','offline'].includes(f.state))throw Error(f.state)
   return {active:f.state==='ready'}
  },
  async pair(){f.pairs++;return {approved:false}}
 }
 const act=controller(d,{read:()=>f.marker},()=>f.clears++)
 f.run=async(op,disconnected)=>act({op,disconnected})
 return f
}
test('legacy denial is ambiguous, active application survives refresh without another pair',async()=>{
 const f=fixture()
 assert.equal((await f.run('status')).reviewable,true)
 assert.equal((await f.run('pair')).phase,'approval')
 assert.equal((await f.run('status')).phase,'approval')
 assert.equal((await f.run('clear',true)).phase,'locked')
 assert.equal((await f.run('pair')).phase,'locked')
 assert.equal(f.pairs,1)
 f.state='waiting'
 assert.equal((await f.run('status')).phase,'waiting')
 f.state='ready'
 assert.equal((await f.run('status')).phase,'ready')
 assert.equal(f.clears,0)
})
test('expiry of a local hint returns to verification, never automatic cleanup',async t=>{
 let now=10
 t.mock.method(Date,'now',()=>now)
 const f=fixture()
 await f.run('status');await f.run('pair')
 now+=600001
 assert.equal((await f.run('status')).phase,'denied')
 assert.equal((await f.run('clear')).phase,'locked')
 assert.equal(f.clears,0)
})
test('local cleanup needs a fresh status, owner confirmation, no marker and final veto check',async()=>{
 for(const reason of ['fresh','confirmation','marker','ready','offline','confirmed']){
  const f=fixture()
  if(reason!=='fresh')await f.run('status')
  if(reason==='marker')f.marker='pending'
  if(['ready','offline'].includes(reason))f.state=reason
  const r=await f.run('clear',reason!=='confirmation')
  assert.equal(r.phase,reason==='confirmed'?'cleared':reason==='offline'?'offline':'locked')
  assert.equal(f.clears,Number(reason==='confirmed'))
 }
})
test('unresolved local messages block both re-pair and cleanup under a legacy denial',async()=>{
 const f=fixture()
 f.marker='pending'
 assert.equal((await f.run('status')).phase,'review')
 assert.equal((await f.run('pair')).phase,'locked')
 assert.equal((await f.run('clear',true)).phase,'locked')
 assert.equal(f.clears+f.pairs,0)
})
