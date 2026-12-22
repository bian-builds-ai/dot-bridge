import {createInterface} from 'node:readline'
import {readFileSync} from 'node:fs'
import {createSimulation} from './index.mjs'

async function main(){
  const args=process.argv.slice(2)
  if(args.length>1)throw Error('invalid_config')
  let config={}
  if(args.length){
    try{config=JSON.parse(readFileSync(args[0],'utf8').replace(/^\uFEFF/,''))}
    catch{throw Error('invalid_config')}
  }
  const sim=createSimulation(config)
  const input=createInterface({input:process.stdin,crlfDelay:Infinity})
  const flush=async()=>{
    for(const text of await sim.drain())console.log('模拟回信 ·',text)
    console.log(JSON.stringify(sim.stats()))
  }
  if(process.stdin.isTTY)console.log('离线模拟 · 只用虚构文本。每行一条，空行处理本轮，/exit 处理后退出。')
  let id=0,pending=false
  try{
    for await(const line of input){
      if(line==='/exit')break
      if(!line.trim()){
        await flush()
        pending=false
      }else if(sim.receive(++id,line))pending=true
      else console.error('未接收，请检查文本或先用空行处理队列。')
    }
    if(pending)await flush()
  }finally{
    input.close()
    await sim.close()
  }
}
main().catch(e=>{
  if(e.message==='review_required')console.error('模拟回执丢失，已停止，未重发。')
  else if(/^invalid_(config|maxBatch|maxWaitMs|capacity|latencyMs|reply|fault)$/.test(e.message))
    console.error('配置错误 ·',e.message)
  else console.error('模拟中止，请检查配置和运行环境。')
  process.exitCode=1
})
