// Test-only host. Privileged fixture controls stay on the parent IPC pipe.
import {oauthDemo} from '../fixtures/oauth-demo.mjs'

if(!process.send)throw Error('ipc_required')
let d,now
process.once('disconnect',()=>process.exit())
process.on('message',async({op,value})=>{
  try{
    let result=true
    switch(op){
      case 'open':{
        now=value.now
        d=await oauthDemo({path:value.path,key:Buffer.from(value.key,'base64'),clock:()=>now})
        result={origin:d.origin,resource:d.resource,client_id:d.client_id}
        break
      }
      case 'approve':d.approve(value);break
      case 'submit':
        await d.f.call({op:'submit',id:value,text:'Synthetic SDK input'})
        if(await d.f.dispatch()!=='delivered')throw Error()
        result=JSON.parse(d.f.frames.at(-1).body).eventId
        break
      case 'answered':result=(await d.f.call({op:'query',id:value})).answer==='Synthetic SDK reply';break
      case 'expire':now+=301000;break
      case 'inactive':result=(await d.f.call({op:'status'})).state==='inactive';break
      case 'stop':await d.close();process.disconnect();return
      default:throw Error()
    }
    process.send({result})
  }catch{process.send({failed:true})}
})
