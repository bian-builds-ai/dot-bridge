import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'

// Only the launchers and their prompts are real here. Never open the panel or a browser.
for (const entry of ['start.cmd', 'sites\\start.cmd']) {
  test('Windows isolated launch: '+entry, {skip:process.platform!=='win32'}, t=>{
    const dir=mkdtempSync(join(tmpdir(),'Bridge 中文 ! '))
    t.after(()=>rmSync(dir,{recursive:true,force:true}))
    const profile=join(dir,'profile')
    const device=join(profile,'Bridge-C14')
    for (const path of [device,join(dir,'sites'),join(dir,'examples')]) mkdirSync(path,{recursive:true})
    for (const f of ['start.cmd','sites/start.cmd','sites/startup.txt'])
      copyFileSync(new URL('../'+f,import.meta.url),join(dir,f))
    const put=(file,text)=>writeFileSync(join(dir,'sites',file),text)
    put('guide.html','')
    put('prepare.mjs',"console.log('MOCK PREPARE')")
    put('../examples/sites-adapter.mjs',"console.log('MOCK DEMO')")
    put('panel.mjs',"console.log('MOCK PANEL')")
    put('version.cjs',"Object.defineProperty(process.versions,'node',{value:process.env.TEST_VERSION})")
    const sys=join(process.env.SystemRoot,'System32')
    function run(version,check=false,profilePath=profile) {
      const env={SystemRoot:process.env.SystemRoot,ComSpec:join(sys,'cmd.exe'),LOCALAPPDATA:profilePath,
        PATH:version==='missing'?sys:dirname(process.execPath)+';'+sys}
      if(version==='broken') env.NODE_OPTIONS='--require=./not-present.cjs'
      else if(version && version!=='missing'){
        env.NODE_OPTIONS='--require=./version.cjs'
        env.TEST_VERSION=version
      }
      const r=spawnSync(env.ComSpec,['/d','/c',entry+(check?' --check':'')],{
        cwd:dir,env,encoding:'utf8',timeout:15000,windowsHide:true
      })
      assert.ifError(r.error)
      assert.doesNotMatch(r.stdout+r.stderr,/�|not recognized/)
      return r
    }
    const marker=join(device,'pending.id')
    const file=join(device,'device.dpapi')
    writeFileSync(marker,'mock-pending')
    const orphan=run()
    assert.equal(orphan.status,1)
    assert.match(orphan.stdout,/待核对/)
    assert.doesNotMatch(orphan.stdout,/MOCK/)
    writeFileSync(file,'mock-device')
    for (const [v,msg] of [['missing',/未在系统/],['23.11.0',/版本过低/],['broken',/无法运行/]]) {
      const r=run(v)
      assert.equal(r.status,1)
      assert.match(r.stdout,msg)
      assert.doesNotMatch(r.stdout,/MOCK/)
    }
    for (const v of ['24.0.0','25.0.0']) {
      const r=run(v)
      assert.equal(r.status,0)
      assert.match(r.stdout,/MOCK PANEL/)
      assert.doesNotMatch(r.stdout,/MOCK DEMO|MOCK PREPARE/)
    }
    const offline=run(null,true)
    assert.equal(offline.status,0)
    assert.match(offline.stdout,/MOCK DEMO[\s\S]*MOCK PREPARE[\s\S]*离线检查通过/)
    assert.doesNotMatch(offline.stdout,/MOCK PANEL/)
    put('panel.mjs','process.exit(1)')
    assert.equal(run().status,1)
    put('prepare.mjs','process.exit(1)')
    assert.equal(run(null,true).status,1)
    const first=run(null,false,join(dir,'fresh'))
    assert.equal(first.status,1)
    assert.match(first.stdout,/离线检查或打开指南失败/)
    assert.equal(readFileSync(marker,'utf8'),'mock-pending')
    assert.equal(readFileSync(file,'utf8'),'mock-device')
  })
}
