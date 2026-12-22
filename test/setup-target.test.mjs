import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const setup=readFileSync(new URL('../sites/setup.mjs',import.meta.url),'utf8').replace(/^import .*$/gm,'')
const original='https://one.invalid'
for(const [label,target,pending,allow] of [
 ['same',original,false,true],['different','https://two.invalid',false,false],
 ['missing',undefined,false,false],['path',original+'/x',false,false],
 ['pending',original,true,false]
])test('saved device target '+label,async()=>{
 const calls=[],messages=[]
 const process={argv:['node','setup.mjs',target],exitCode:0}
 const log=(...args)=>messages.push(args.join(' '))
 await runInNewContext('(async()=>{'+setup+'})()',{
  process,console:{log,error:log},journal:{read:()=>pending},saved:()=>true,
  enroll:()=>calls.push('enroll'),erase:()=>calls.push('erase'),
  restore(){calls.push('restore');return {url:original,pair(){calls.push('pair');return {approved:false}}}}
 })
 assert.deepEqual(calls,pending?[]:allow?['restore','pair']:['restore'])
 assert.equal(process.exitCode,allow?0:1)
 assert.doesNotMatch(messages.join(' '),/https:/)
})
