import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const html=readFileSync(new URL('../sites/guide.html',import.meta.url),'utf8')
// Exercise the actual inline guide without a browser, network, or system clipboard.
function guide(writeText){
  const ui={},listeners=[]
  function get(id){
    return ui[id]??={value:'',style:{setProperty(){}},dataset:{},validity:{valid:true},
      focus(){},select(){this.selected=true},showModal(){this.open=true},close(){this.open=false}}
  }
  for(const [,id] of html.matchAll(/ id="([^"]+)"/g))get(id)
  for(const [,id,body] of html.matchAll(/<template id="(\w+)">([\s\S]*?)<\/template>/g))get(id).innerHTML=body
  for(const [,id,value] of html.matchAll(/<input type="number" id="(\w+)"[^>]+value="(\d+)"/g))
    get(id).value=get(id).defaultValue=value
  get('envText').value=html.match(/<textarea id="envText"[^>]*>([^<]*)/)[1]
  get('plan').value='125'
  const modes=[...html.matchAll(/name="mode" value="(\w+)"( checked)?/g)].map(([,value,checked])=>({value,checked:!!checked}))
  const document={
    documentElement:get('root'),getElementById:get,
    querySelector:q=>q.includes(':checked')?modes.findLast(m=>m.checked):get('heading'),
    querySelectorAll:q=>q==='input[name=mode]'?modes:[],
    addEventListener:(type,fn)=>{if(type==='click')listeners.push(fn)}
  }
  const script=html.match(/<script>([\s\S]+?)<\/script>/)[1]
  runInNewContext(script,{document,navigator:{clipboard:{writeText}},window:{scrollTo(){}},matchMedia:()=>({matches:false})})
  function click(id,dataset={}){
    for(const fn of listeners)fn({target:{closest:()=>({id,dataset})}})
  }
  function go(step,id='next'){click(id,{go:String(step)})}
  function choose(mode,consent=true){
    for(const m of modes)m.checked=m.value===mode
    modes.find(m=>m.checked).onchange()
    if(mode!=='check'&&consent){ui.consent.checked=true;ui.consent.onchange()}
    return ui.siteText.value
  }
  return {ui,choose,go,click}
}

test('formal setup and rehearsal use separate cards, pairing and clipboard content',async()=>{
  let copied
  const {go,ui,click}=guide(value=>{copied=value})
  const page=()=>ui.main.innerHTML
  assert.match(page(),/开始设置.*先看演示/)
  go(1,'demo');go(2)
  assert.match(page(),/模拟演示/)
  assert.doesNotMatch(page(),/copySite|copyDot/)
  await ui.copy.onclick()
  assert.match(copied,/^【界面演示，请勿执行】/)
  go(2);go(2);go(3)
  click('different')
  assert.match(page(),/disabled>模拟批准配对/)
  click('different')
  ui.match.checked=true
  ui.match.onchange()
  go(4)
  ui.use.onclick()
  await ui.copy.onclick()
  assert.match(copied,/^【界面演示，请勿执行】.*小芽/)
  assert.doesNotMatch(copied,/c14_read|c14_reply/)
  go(5);go(0);go(1);go(2)
  assert.match(ui.siteText.value,/仅做只读检查/)
  for(let i=2;i<=5;i++){
    if(i!==2)go(i)
    assert.match(page(),/正式设置/)
    assert.doesNotMatch(page(),/小芽|模拟批准|填入示例|7A3F|模拟订阅/)
    if(i===3)assert.match(page(),/16 位编号[\s\S]*不一致就停下/)
    if(i===4)assert.match(page(),/找不到插件/)
    if(i===5)assert.match(page(),/核实停订/)
  }
  go(0);go(2,'reuse')
  assert.equal(ui.copySite.disabled,true)
  ui.consent.checked=true;ui.consent.onchange()
  assert.match(ui.siteText.value,/明确确认唯一目标/)
})

test('local calculator and message walkthrough require no account or network',()=>{
  const {ui,click}=guide()
  assert.match(html,/connect-src 'none'/)
  assert.doesNotMatch(html,/fetch\(|localStorage|sessionStorage|<script src=/)
  click('',{view:'flow'})
  for(let i=1;i<=9;i++){
    assert.ok(ui.frame.innerHTML.includes(i+' / 9'))
    ui.nextMsg.onclick()
  }
  assert.equal(ui.flow.open,false)
  click('',{view:'cost'})
  for(const [rounds,over] of [['10','false'],['1107','false'],['1108','true']]){
    click('',{rounds})
    assert.equal(ui.estimate.dataset.over,over)
  }
  ui.calls.value=''
  ui.calls.oninput()
  assert.equal(ui.calcBody.hidden,true)
  ui.defaults.onclick()
  assert.equal(ui.calcBody.hidden,false)
})

test('guide defaults to inspection and separates new, reuse and pairing approvals',async()=>{
  let copied
  const {ui:g,choose,go}=guide(text=>{copied=text})
  go(1);go(2)
  await g.copySite.onclick()
  assert.match(copied,/仅做只读检查/)
  assert.doesNotMatch(copied,/setup\.mjs|prepare\.mjs|BRIDGE_VAULT/)
  const fresh=choose('new')
  assert.equal(g.siteResult.textContent,'')
  assert.match(fresh,/经我批准.*新建一个/)
  assert.match(fresh,/全新 D1/)
  assert.match(fresh,/worker\.mjs、build\.mjs 和 .openai\/hosting.json/)
  const reuse=choose('reuse')
  assert.match(reuse,/明确确认唯一目标/)
  assert.match(reuse,/禁止新建、重新部署、覆盖、清库或轮换密钥/)
  assert.doesNotMatch(reuse,/node build|全新 D1/)
  for(const text of [fresh,reuse]){
    for(const rule of ['共享托管额度','已有设备文件','另征得','DPAPI','ready-hidden','隐藏标准输入','16 位配对编号'])
      assert.ok(text.includes(rule),rule)
  }
  assert.equal(choose('check'),copied)
})

test('subscription requires a plugin name, resets stale text and limits tool use',async()=>{
  let copied
  const {ui:g,go}=guide(text=>{copied=text})
  go(4)
  assert.equal(g.copyDot.disabled,true)
  g.plugin.value='演示 Bridge · Test'
  g.plugin.oninput()
  await g.copyDot.onclick()
  assert.match(copied,/「演示 Bridge · Test」.*bridge\.c14\.message.*data\.messageId.*c14_read.*c14_reply.*不轮询/)
  for(const input of ['','  ','https://example.invalid','a'.repeat(64),'123456','插件」另用其他桥']){
    g.plugin.value=input
    g.plugin.oninput()
    assert.equal(g.copyDot.disabled,true)
    assert.equal(g.dotText.value,'')
    assert.equal(g.dotResult.textContent,'')
  }
})

test('clipboard refusal opens the correct preview and selects text for manual copy',async()=>{
  const {ui:g,go}=guide(async()=>{throw Error('permission denied')})
  go(4)
  g.plugin.value='Demo'
  g.plugin.oninput()
  for(const [btn,key] of [['copyDot','dot'],['copySite','site']]){
    if(key==='site')go(2)
    await g[btn].onclick()
    assert.equal(g[key+'Box'].open,true)
    assert.equal(g[key+'Text'].selected,true)
    assert.match(g[key+'Result'].textContent,/Ctrl\+C/)
  }
})

test('setup round trips preserve mode, button, copied instructions and valid plugin only in this session',async()=>{
  let copied
  const {ui,go,choose}=guide(v=>{copied=v})
  go(1);go(2)
  for(const [mode,label] of [['new','复制新建指令'],['reuse','复制复用指令']]){
    const prompt=choose(mode),tip=ui.route.textContent
    go(3);go(2)
    assert.equal(ui.copySite.textContent,label)
    assert.equal(ui.route.textContent,tip)
    assert.equal(ui.siteText.value,'')
    ui.consent.checked=true;ui.consent.onchange()
    await ui.copySite.onclick()
    assert.equal(copied,prompt)
    go(3);go(4)
    assert.equal(ui.plugin.value,'')
    ui.plugin.value='测试 Bridge'
    ui.plugin.oninput()
    const subscription=ui.dotText.value
    go(5);go(4)
    assert.equal(ui.plugin.value,'测试 Bridge')
    assert.equal(ui.restorePlugin.hidden,false)
    assert.equal(ui.plugin.readOnly,true)
    assert.equal(ui.copyDot.disabled,true)
    assert.equal(ui.dotText.value,'')
    copied=''
    await ui.copyDot.onclick()
    assert.equal(copied,'')
    ui.keepPlugin.onclick()
    assert.equal(ui.restorePlugin.hidden,true)
    assert.equal(ui.plugin.readOnly,false)
    assert.equal(ui.copyDot.disabled,false)
    await ui.copyDot.onclick()
    assert.equal(copied,subscription)
    go(3);go(2)
  }
  go(0);go(1);go(2)
  assert.match(ui.siteText.value,/仅做只读检查/)
  go(3);go(4)
  assert.equal(ui.plugin.value,'')
  ui.plugin.value='https://example.invalid';ui.plugin.oninput()
  go(5);go(4)
  assert.equal(ui.plugin.value,'')
  assert.equal(ui.copyDot.disabled,true)
})

test('new site manifest has a redacted example and explicit source and stop rules',()=>{
  const {go,choose}=guide()
  go(1);go(2)
  const fresh=choose('new')
  const docs=readFileSync(new URL('../docs/sites.md',import.meta.url),'utf8')
  const example=JSON.parse(docs.match(/~~~json\s+(.+)\s+~~~/)[1])
  assert.deepEqual(example,{project_id:'<新站实际ID>',d1:'DB',capabilities:['mcp']})
  assert.ok(fresh.includes(JSON.stringify(example)))
  assert.match(fresh,/Codex.*独立部署目录生成 \.openai\/hosting\.json.*本次新建结果.*绑定名 DB.*不得使用占位值.*立即停止并报告/)
  for(const mode of ['reuse','check'])assert.doesNotMatch(choose(mode),/hosting\.json|新站实际ID/)
})

test('environment help is read-only and absent in rehearsal',async()=>{
  let copied
  const {go,ui}=guide(v=>{copied=v})
  go(1,'demo')
  assert.doesNotMatch(ui.main.innerHTML,/copyEnv/)
  go(0);go(1)
  assert.match(ui.main.innerHTML,/copyEnv/)
  await ui.copyEnv.onclick()
  assert.match(copied,/只读检查.*持久 PATH.*Node\.js 24.*临时环境.*不要安装、改设置、读取设备文件、联网、部署或配对/)
})

test('product labels agree while protocol remains C14',()=>{
  for(const file of ['sites/startup.txt','sites/guide.html','sites/panel.html','sites/README.md','docs/sites.md','README.md','README.en.md']){
    const text=readFileSync(new URL('../'+file,import.meta.url),'utf8')
    assert.match(text,/C17\b/)
    assert.doesNotMatch(text,/C17-\d/)
  }
  assert.match(html,/C14 协议/)
})

test('restored plugin cannot be reused without confirmation even in the same mode',async()=>{
  const {ui,go}=guide(async()=>{throw Error('denied')})
  go(2,'reuse');go(3);go(4)
  assert.equal(ui.restorePlugin.hidden,true)
  ui.plugin.value='原站点';ui.plugin.oninput()
  go(3);go(2);go(3);go(4)
  ui.plugin.oninput()
  assert.equal(ui.dotText.value,'')
  assert.equal(ui.copyDot.disabled,true)
  ui.clearPlugin.onclick()
  assert.equal(ui.plugin.value,'')
  go(5);go(4)
  assert.equal(ui.plugin.value,'')
  assert.equal(ui.copyDot.disabled,true)
  ui.plugin.value='新站点';ui.plugin.oninput()
  go(5);go(4)
  ui.keepPlugin.onclick()
  await ui.copyDot.onclick()
  assert.match(ui.dotResult.textContent,/Ctrl\+C/)
  assert.match(ui.dotText.value,/「新站点」/)
  assert.doesNotMatch(ui.dotText.value,/原站点/)
})

test('panel points to the subscription title and only new sites get build instructions',()=>{
  const {go,choose}=guide()
  go(1);go(2)
  const fresh=choose('new')
  const docs=readFileSync(new URL('../docs/sites.md',import.meta.url),'utf8')
  const panel=readFileSync(new URL('../sites/panel.html',import.meta.url),'utf8')
  assert.match(panel,/进入「请原有的 Dot 订阅」/)
  assert.match(html,/id="setup4"><h2[^>]*>请原有的 Dot 订阅</)
  assert.doesNotMatch(panel,/按第 3 步生成指令/)
  for(const t of [fresh,docs])assert.match(t,/独立部署目录根目录.*工作目录.*node build\.mjs.*dist\/server\/index\.js.*worker\.mjs 字节一致.*停止，不部署/)
  for(const m of ['reuse','check'])assert.doesNotMatch(choose(m),/dist\/server|node build\.mjs/)
})

test('hub is informational and device consent gates manual and clipboard paths',async()=>{
 let copied=''
 const {go,ui,choose,click}=guide(text=>{copied=text})
 click('hub',{view:'hub'})
 assert.equal(ui.hub.open,true)
 go(2)
 for(const m of ['new','reuse']){
  assert.equal(choose(m,false),'')
  assert.equal(ui.copySite.disabled,true)
  assert.equal(ui.siteBox.hidden,true)
  await ui.copySite.onclick()
  assert.equal(copied,'')
  assert.match(choose(m),/另征得/)
  ui.consent.checked=false;ui.consent.onchange()
  assert.equal(ui.siteText.value,'')
 }
 assert.match(choose('check'),/仅做只读检查/)
 assert.equal(ui.copySite.disabled,false)
})
