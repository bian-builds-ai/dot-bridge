import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {join} from 'node:path'

const code=readFileSync(new URL('../sites/device.mjs',import.meta.url),'utf8')
 .replace(/^import .*$/gm,'').replaceAll('export ','')
for(const status of [1,null,0])test('enroll gates hidden input on local decision '+status,async()=>{
 const calls=[]
 const stdin={isTTY:true,setRawMode(){calls.push('input');throw Error('stop before input')}}
 const env={LOCALAPPDATA:'mock',SystemRoot:'mock'}
 const enroll=runInNewContext(code+'\nenroll',{
  process:{platform:'win32',env,stdin},join,existsSync:()=>false,
  readFileSync(){throw Object.assign(Error(),{code:'ENOENT'})},
  spawnSync(_file,args){calls.push('prompt');assert.ok(args.at(-1).includes('DPAPI'));return {status}},
  writeFileSync(){calls.push('write')}
 })
 await assert.rejects(enroll('https://invalid.example'))
 assert.deepEqual(calls,[])
 await assert.rejects(enroll('https://fixture'+'.chatgpt.site'))
 assert.deepEqual(calls,status===0?['prompt','input']:['prompt'])
})
