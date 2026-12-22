import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {bindLocal} from '../src/v8/http.mjs'

function fake(errors){
  const http=new EventEmitter()
  http.calls=[]
  http.listen=(port,host)=>{
    assert.equal(host,'127.0.0.1')
    if(http.calls.length)assert.ok(port>=20000&&port<60000)
    http.calls.push(port)
    const code=errors.shift()
    http.address=()=>({port})
    queueMicrotask(()=>code?http.emit('error',Object.assign(Error(code),{code})):http.emit('listening'))
  }
  return http
}
for(const code of ['EADDRINUSE','EACCES']){
  test('automatic port retries '+code+' without changing saved issuer policy',async()=>{
    const http=fake([code])
    assert.equal(await bindLocal(http),http.calls[1])
    assert.equal(http.calls[0],0)
    assert.equal(http.calls.length,2)
    assert.equal(http.listenerCount('error')+http.listenerCount('listening'),0)
    const saved=fake([code])
    await assert.rejects(bindLocal(saved,23456),{code})
    assert.deepEqual(saved.calls,[23456])
  })
}
test('automatic port bounds retries and propagates unrelated errors',async()=>{
  const http=fake(Array(12).fill('EACCES'))
  await assert.rejects(bindLocal(http),/no_loopback_port/)
  assert.equal(http.calls.length,12)
  const other=fake(['EINVAL'])
  await assert.rejects(bindLocal(other),{code:'EINVAL'})
  assert.deepEqual(other.calls,[0])
})
