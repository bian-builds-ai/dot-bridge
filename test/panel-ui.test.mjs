import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {setImmediate} from 'node:timers/promises'

const html=readFileSync(new URL('../sites/panel.html',import.meta.url),'utf8')
const script=html.split('<script nonce="NONCE">')[1].split('</script>')[0]
const ready={phase:'ready',active:true,until:Date.now()+900000,expiry:Date.now()+300000}

// Exercise the actual inline script. No sockets, device files, timers or clipboard.
async function panel(first=ready){
 const ui={},calls=[],timers=new Map()
 for(const [,tag,id] of html.matchAll(/<(\w+) id="([^"]+)"/g))
   ui[id]={tag,id,value:'',dataset:{}}
 let reply=first,approve=false
 const document={getElementById:id=>ui[id],querySelectorAll:tag=>Object.values(ui).filter(e=>e.tag===tag)}
 runInNewContext(script,{
   document,confirm:()=>approve,AbortSignal:{timeout:()=>null},
   setTimeout(fn,ms){timers.set(fn,ms);return fn},clearTimeout:fn=>timers.delete(fn),
   async fetch(url,opts){
     calls.push({url,...JSON.parse(opts.body)})
     if(reply==='network')throw Error()
     return {ok:reply!=='http',json:async()=>reply}
   }
 })
 await setImmediate()
 return {ui,calls,timers,
   type(text){ui.msg.value=text;ui.msg.oninput()},
   click(key,next,ok=false){
     const b=ui[key]
     assert.ok(!b.disabled&&!b.hidden,key)
     reply=next;approve=ok
     return b.onclick()
   },
   check(next){reply=next;ui.checked.checked=true;return ui.checked.onchange()},
   async advance(next,expected){
     assert.equal(timers.size,1)
     const [[fn,ms]]=timers
     if(expected)assert.equal(ms,expected)
     timers.delete(fn);reply=next;await fn()
   }
 }
}

test('panel blocks unsafe drafts locally and checks both deadlines without idle polling',async()=>{
 const p=await panel()
 assert.equal(p.ui.state.textContent,'已连接')
 for(const text of ['  ','https://example.invalid','@','1234567','验证码','x'.repeat(181)]){
   p.type(text);assert.equal(p.ui.send.disabled,true)
 }
 p.type('你好')
 assert.equal(p.ui.send.disabled,false)
 await p.advance()
 assert.equal(p.ui.send.disabled,true)
 assert.match(p.ui.state.textContent,/刷新授权/)
 assert.equal(p.calls.length,1)
 for(const key of ['until','expiry']){
   await p.click('status',{...ready,[key]:Date.now()+29000})
   assert.equal(p.ui.send.disabled,true)
 }
 await p.click('pause',{...ready,paused:true})
 assert.match(p.ui.state.textContent,/暂停/)
 await p.click('pause',{...ready,paused:false})
 assert.equal(p.calls.at(-1).op,'resume')
 assert.equal(p.ui.send.disabled,false)
})

test('panel distinguishes denied, approval, subscription and connected states',async()=>{
 const p=await panel({phase:'denied',reviewable:true})
 assert.match(p.ui.state.textContent,/请核对/)
 assert.equal(p.ui.clear.disabled,true)
 assert.equal(p.ui.pair.hidden,false)
 await p.click('pair',{phase:'approval'},true)
 assert.equal(p.ui.releaseLabel.hidden,true)
 assert.equal(p.ui.clear.disabled,true)
 assert.match(p.ui.tip.textContent,/16 位/)
 assert.equal(p.ui.pair.hidden,true)
 await p.click('status',{phase:'waiting',until:ready.until})
 assert.match(p.ui.state.textContent,/等待 Dot 订阅/)
 assert.equal(p.ui.send.disabled,true)
 assert.doesNotMatch(p.ui.times.textContent,/订阅截止/)
 await p.click('status',ready)
 assert.match(p.ui.times.textContent,/订阅截止/)
})

test('lost send receipt recovers by status and confirms only the displayed reply',async()=>{
 const p=await panel()
 p.type('test')
 await p.click('send','network')
 assert.equal(p.ui.msg.value,'')
 assert.match(p.ui.activity.textContent,/勿重发/)
 await p.advance({phase:'pending',id:'one'},8000)
 assert.equal(p.ui.close.disabled,true)
 assert.equal(p.ui.confirm.hidden,true)
 await p.advance({phase:'opened',id:'one'},3000)
 assert.match(p.ui.state.textContent,/已读/)
 await p.advance({phase:'complete',id:'one',answer:'<b>ok</b>'},3000)
 assert.equal(p.ui.answer.textContent,'<b>ok</b>')
 assert.equal(p.ui.clear.disabled,true)
 await p.click('confirm',ready)
 assert.equal(p.calls.at(-1).id,'one')
 assert.match(p.ui.activity.textContent,/已清除桥内/)
 assert.deepEqual(p.calls.map(x=>x.op),['status','send','status','status','status','confirm'])
 assert.equal(p.ui.answer.textContent,'')
})

test('an empty result does not resolve uncertainty or override controller review',async()=>{
 const p=await panel()
 p.type('test')
 await p.click('send','http')
 await p.advance(ready,8000)
 assert.equal(p.ui.checkedLabel.hidden,false)
 assert.equal(p.ui.send.disabled,true)
 await p.check({phase:'review'})
 assert.equal(p.ui.checkedLabel.hidden,true)
 assert.equal(p.ui.confirm.hidden,true)
 assert.equal(p.ui.close.disabled,true)
 assert.equal(p.ui.send.disabled,true)
 assert.deepEqual(p.calls.map(x=>x.op),['status','send','status','status'])
})

test('automatic queries stop at their limits and never repeat a send',async()=>{
 const p=await panel()
 p.type('test')
 const pending={phase:'pending',id:'one'}
 await p.click('send',pending)
 for(let i=0;i<40;i++)await p.advance(pending,3000)
 assert.equal(p.timers.size,0)
 assert.match(p.ui.tip.textContent,/手动|刷新状态/)
 assert.equal(p.calls.filter(c=>c.op==='poll'&&c.id==='one').length,40)
 await p.click('status','network')
 for(let i=0;i<4;i++)await p.advance('network',8000)
 assert.equal(p.timers.size,0)
 assert.match(p.ui.tip.textContent,/已暂停/)
 assert.equal(p.calls.filter(c=>c.op==='send').length,1)
 assert.ok(p.calls.every(c=>c.url==='/control'))
})

test('missing reply and lost clear response never claim success or repeat confirmation',async()=>{
 const p=await panel({phase:'complete',id:'one'})
 assert.equal(p.ui.confirm.hidden,true)
 await p.advance({phase:'complete',id:'one',answer:'ok'},8000)
 await p.click('confirm','network')
 assert.equal(p.ui.confirm.hidden,true)
 assert.equal(p.ui.clear.disabled,true)
 await p.advance({phase:'review'},8000)
 assert.doesNotMatch(p.ui.activity.textContent,/已清除/)
 assert.deepEqual(p.calls.map(c=>c.op),['status','status','confirm','status'])
})

test('locked, busy and closed panels prevent sending, and cleanup requires confirmation',async()=>{
 for(const [action,phase] of [['clear','cleared'],['close','closed'],['exit','exit']]){
   const p=await panel({phase:'busy'})
   assert.equal(p.ui.send.disabled,true)
   await p.click('status',{phase:'locked'})
   assert.equal(p.ui.close.disabled,true)
   assert.equal(p.ui.clear.disabled,true)
   if(action==='clear'){
     await p.click('status',{phase:'denied',reviewable:true})
     assert.equal(p.ui.clear.disabled,true)
     p.ui.released.checked=true;p.ui.released.onchange()
   }
   if(action==='close')await p.click('status',{phase:'waiting'})
   if(action!=='exit'){
     await p.click(action,{phase})
     assert.equal(p.calls.at(-1).op,'status')
   }
   await p.click(action,{phase},true)
   assert.equal(p.calls.at(-1).op,action)
   assert.equal(p.ui.status.disabled,true)
   assert.equal(p.ui.send.disabled,true)
   assert.equal(p.timers.size,0)
 }
})
