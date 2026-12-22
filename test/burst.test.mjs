import {group} from '../src/burst.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
const m=(at,p={})=>({at,peer:'x',account:'a',adapter:'onebot11',source:String(at),text:'hi',...p})
test('window measured from first, not extended',()=>{
 const r=group([m(0),m(2000),m(2200)])
 assert.deepEqual(r.map(x=>x.release),[2200,4400])
 assert.equal(r[0].text,'hi\nhi')
 assert.equal(r[0].parts[1].source,'2000')
})
test('never merge across peer, protocol or account',()=>{
 for(const k of ['account','adapter','peer'])assert.equal(group([m(0),m(1,{[k]:'y'})]).length,2)
})
test('text limit includes separators',()=>{
 assert.equal(group([m(0,{text:'a'.repeat(498)}),m(1)]).length,2)
 assert.equal(group([m(0,{text:'a'.repeat(497)}),m(1)]).length,1)
})
test('zero window disables batching, reject malformed or unsorted',()=>{
 assert.equal(group([m(0),m(1)],0).length,2)
 assert.throws(()=>group([m(1),m(0)]))
 assert.throws(()=>group([m(0,{text:''})]))
 assert.throws(()=>group([m(0)],-2))
})
