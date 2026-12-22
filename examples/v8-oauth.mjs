import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {oauthDemo} from '../fixtures/oauth-demo.mjs'

const d=await oauthDemo()
try{
  const discovery=await d.http('/.well-known/oauth-protected-resource/mcp')
  assert.equal(discovery.data.resource,d.resource)
  const tokens=await d.login(),first=d.mcp(tokens.access_token)
  assert.equal(await first.init(),200)
  assert.ok((await first.rpc('events/subscribe',d.f.subscription())).data.result.id)
  const id=randomUUID()
  await d.f.call({op:'submit',id,text:'Synthetic input'})
  assert.equal(await d.f.dispatch(),'delivered')
  const {eventId}=JSON.parse(d.f.frames.at(-1).body)
  assert.ok((await first.rpc('tools/call',{name:'read_event',arguments:{eventId}})).data.result)
  const rotated=await d.refresh(tokens.refresh_token)
  const next=d.mcp(rotated.data.access_token)
  assert.equal(await next.init(),200)
  assert.ok((await next.rpc('tools/call',{name:'reply_event',arguments:{eventId,text:'Synthetic reply'}})).data.result)
  assert.equal((await d.f.call({op:'query',id})).answer,'Synthetic reply')
  await d.revoke(rotated.data.refresh_token)
  assert.equal((await next.rpc('ping')).status,401)
  assert.equal((await d.f.call({op:'status'})).state,'inactive')
  console.log('OAuth loopback: PKCE, MCP, rotation, synthetic reply and revocation passed.')
}finally{await d.close()}
