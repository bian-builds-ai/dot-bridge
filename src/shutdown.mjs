import {once} from 'node:events'

export const exited=child=>!child||child.exitCode!=null||child.signalCode!=null
export async function stopDashboard(child,timeout=15000){
 if(!child)return
 if(!exited(child)){
   const controller=new AbortController()
   const timer=setTimeout(()=>controller.abort(),timeout)
   try{
     const stopped=once(child,'exit',{signal:controller.signal})
     try{if(child.connected)child.send('stop')}catch{ /* still require exit */ }
     await stopped
   }finally{
     clearTimeout(timer)
     if(child.connected)child.disconnect()
   }
 }
 if(child.exitCode!==0)throw Error('runtime')
}
