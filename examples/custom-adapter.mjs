// Run with node examples/custom-adapter.mjs. Both ends are local fixtures.
import {createEngine,createLocalConnector} from '../index.mjs'
import {binding,slackDM,message} from '../fixtures/slack-dm.mjs'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'

const outbox=[]
const local=createLocalConnector()
const engine=createEngine({binding,protocol:slackDM(outbox),call:local.call,options:{maxWaitMs:0}})
try{
  assert.ok(engine.receive(message('msg-a','Hello')))
  assert.ok(engine.receive(message('msg-b','Ready?')))
  await engine.tick()
  const {eventId}=local.responder.event()
  assert.equal(local.responder.read(eventId),'Hello\nReady?')
  local.responder.reply(eventId,'Ready.')
  await wait(800)
  await engine.tick()
  assert.equal(engine.sent,1)
  assert.deepEqual(outbox,[{channel:'dm-demo',text:'Ready.'}])
  console.log('Offline DM: 2 inputs, 1 batch, 1 confirmed reply.')
}finally{
  try{await engine.stop()}finally{local.close()}
}
