import {test} from 'node:test'
import assert from 'node:assert/strict'
import {guardedRequest} from '../src/guard.mjs'
for(const status of [401,403,429,302,307]){
 test('halt all operations after '+status,async()=>{
   let calls=0
   const run=guardedRequest(async()=>{calls++;return {status}})
   await assert.rejects(run({op:'status'}),status===429?/rate_limited/:/review_required/)
   for(const op of ['status','query','submit','forget'])await assert.rejects(run({op}),/review_required/)
   assert.equal(calls,1)
 })
}
test('reject global clear before transport',async()=>{
 let calls=0
 const run=guardedRequest(async()=>{calls++;return {status:200}})
 await assert.rejects(run({op:'clear'}),/not_allowed/)
 assert.equal(calls,0)
 assert.equal((await run({op:'status'})).status,200)
})
