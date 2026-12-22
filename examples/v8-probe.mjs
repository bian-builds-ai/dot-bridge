import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {probe} from './v8-client.mjs'

async function run(dir){
  const entry=fileURLToPath(new URL('../v8-local.mjs',import.meta.url))
  let child,exit,lines,timer
  async function line(){
    const {value,done}=await lines.next()
    if(done)throw Error('service_exited')
    return value
  }
  async function start(){
    child=spawn(process.execPath,[entry,'serve',dir],{stdio:['pipe','pipe','inherit'],windowsHide:true})
    timer=setTimeout(()=>child.kill(),20000)
    child.stdin.on('error',()=>{})
    exit=new Promise(resolve=>{
      child.once('error',()=>resolve(-1))
      child.once('close',resolve)
    })
    lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
    return JSON.parse(await line())
  }
  async function stop(){
    if(!child)return
    child.stdin.end('stop\n')
    const status=await exit
    clearTimeout(timer)
    child=null
    if(status!==0)throw Error('service_failed')
  }
  try{
    const info=await start()
    await probe(info,async digest=>{
      child.stdin.write('approve '+digest+'\n')
      if(await line()!=='armed')throw Error('approval_failed')
    },async()=>{
      await stop()
      if((await start()).url!==info.url)throw Error('origin_changed')
    })
  }finally{await stop()}
}
try{
  await run(process.argv[2])
  console.log('PASS discovery PKCE MCP scopes restart refresh revocation')
}catch{
  console.error('probe_failed')
  process.exitCode=1
}
