import {createInterface} from 'node:readline/promises'
import {enroll,restore,saved,erase,journal} from './device.mjs'
try{
 if(process.argv[2]==='clear-local'){
  if(!process.stdin.isTTY||!process.stdout.isTTY||journal.read())throw Error()
  const rl=createInterface({input:process.stdin,output:process.stdout})
  try{
   const answer=await rl.question('仅限无法解密且已在本人站点断开、停订并核实没有申请或待处理消息。确认删除本机凭据请输入 CLEAR，其他输入取消。 ')
   if(answer!=='CLEAR')throw Error()
   erase()
   console.log('local cleared',!saved())
  }finally{rl.close()}
 }
 else{
 if(journal.read())throw Error()
 if(!saved())await enroll(process.argv[2])
 const d=restore()
 if(!process.argv[2]||d.url!==process.argv[2]){
  console.error('站点地址缺失或与已保存的设备配置不一致。已停止，请核对原站点，不要删除配置。')
  throw Error()
 }
 const r=await d.pair()
 console.log('PAIR',r.fp,r.approved?'approved':'pending')
 }
}catch{console.log('FAIL setup');process.exitCode=1}
