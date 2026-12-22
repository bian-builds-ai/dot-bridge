import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
process.chdir(fileURLToPath(new URL('.',import.meta.url)))
assert.ok(Number(process.versions.node.split('.')[0])>=24,'Node.js 24+ required')
for(const args of [['--check','setup.mjs'],['--check','panel.mjs'],['--check','device.mjs'],['panel-test.mjs'],['verify.mjs'],['duration.mjs'],['build.mjs']])
 execFileSync(process.execPath,args,{stdio:'inherit',windowsHide:true,timeout:15000})
assert.ok(readFileSync('worker.mjs').equals(readFileSync('dist/server/index.js')))
console.log('Ready. Local preparation only. No credentials or cloud changes.')
