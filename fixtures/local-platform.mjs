// Test harness representing a platform adapter. Only use on the parent test IPC pipe.
import {startLocalAgent} from '../index.mjs'
if(!process.send)throw Error('test_ipc_required')
const agent=await startLocalAgent(process.argv[2])
process.once('disconnect',()=>agent.close())
agent.events.on('synthetic-event',m=>process.send(m))
agent.events.on('changed',m=>process.send(m))
process.on('message',async request=>{
  try{
    if(request.op==='stop'){
      await agent.close()
      process.disconnect()
      return
    }
    process.send({response:await agent.call(request)})
  }catch{process.send({failed:true})}
})
process.send({response:agent.info})
