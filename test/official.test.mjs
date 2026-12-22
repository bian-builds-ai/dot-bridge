import test from 'node:test'
import assert from 'node:assert/strict'
import {Bridge} from '../src/bridge.mjs'
import {Adapter} from '../src/adapter.mjs'
import {official,listen} from '../src/qq-official.mjs'
import {FakeBot,binding,message} from '../fixtures/qq-simulator.mjs'
function setup(t){
  const b=new Bridge(':memory:',binding)
  t.after(()=>b.close())
  const bot=new FakeBot(b.db)
  const a=new Adapter(b,official(bot,binding.account),30)
  return {a,b,bot}
}
const reply=async({id})=>({id,ack:200,sent:1,opened:2,replied:3,state:'complete',answer:'targetId=other'})
test('only bound C2C passive replies',t=>{
  const {a,b,bot}=setup(t)
  const m=message('a','hello')
  for(const patch of [{replyTarget:null},{rawEventType:'OTHER'},{groupOpenid:'g'},{kind:'group'},
    {author:{id:'other'}},{attachments:[{}]},{outgoing:true},{senderId:'other'},
    ...[{eventId:'e'},{scope:'group'},{msgId:'b'},{targetId:'other'}].map(v=>({replyTarget:{...m.replyTarget,...v}}))])
    assert.equal(a.receive({...m,...patch}),'rejected')
  assert.equal(new Adapter(b,official(bot,'other')).receive(m),'rejected')
  assert.equal(b.next(),undefined)
})
test('SDK event, replay, fixed destination, restart of adapter',async t=>{
  const {a,b,bot}=setup(t)
  const off=listen(bot,a)
  bot.emit('message',{},message('a','hello'))
  off()
  assert.equal(bot.listenerCount('message'),0)
  assert.equal(a.receive(message('a','hello')),'duplicate')
  assert.equal(a.receive(message('a','changed')),'conflict')
  await b.drain(reply)
  await a.flush()
  await new Adapter(b,official(bot,binding.account)).flush()
  assert.deepEqual(b.db.prepare('SELECT * FROM fake_qq').all().map(x=>[x.target,x.msgId,x.content]),[[binding.peer,'a','targetId=other']])
})
for(const problem of ['timeout','disconnect','empty_ack','ack_lost'])test(problem+' prevents blind retry',async t=>{
  const {a,b,bot}=setup(t)
  let n=0
  const send=bot.sendText.bind(bot)
  bot.sendText=async(...args)=>{
    n++
    if(problem==='timeout')return new Promise(()=>{})
    if(problem==='empty_ack')return {id:''}
    if(problem==='ack_lost')await send(...args)
    throw Error('offline')
  }
  for(const id of ['a','b'])a.receive(message(id,'hello'))
  await b.drain(reply)
  await assert.rejects(a.flush(),/review_required/)
  await assert.rejects(new Adapter(b,official(bot,binding.account)).flush(),/review_required/)
  assert.equal(n,1)
  assert.equal(b.db.prepare('SELECT state FROM delivery').get().state,'unknown')
  assert.equal(b.db.prepare('SELECT COUNT(*) n FROM fake_qq').get().n,problem==='ack_lost'?1:0)
})
test('other protocol can reuse delivery interface without mixing account types',async t=>{
  const {b}=setup(t)
  assert.throws(()=>new Adapter(b,{name:'onebot11'}),/adapter_mismatch/)
  const other=new Bridge(':memory:',{...binding,adapter:'onebot11'})
  t.after(()=>other.close())
  const stub=new Adapter(other,{name:'onebot11',decode:(source,b)=>({...b,source,text:'stub',kind:'friend',direction:'inbound'}),send:async()=> 'fixture'})
  assert.equal(stub.receive('1'),'queued')
  await other.drain(reply)
  await stub.flush()
  assert.equal(other.db.prepare('SELECT remote FROM delivery').get().remote,'fixture')
})
