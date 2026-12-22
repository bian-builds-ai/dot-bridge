import {createHash,randomBytes} from 'node:crypto'
import {lstatSync,readdirSync,readFileSync,realpathSync} from 'node:fs'
import {isAbsolute,join,relative,resolve,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'
import {openV8,listenV8} from './index.mjs'
import {initialize} from './src/v8/local-init.mjs'
import {localKey} from './src/v8/local-key.mjs'
import {agentHost} from './src/v8/agent.mjs'
import defaults from './examples/v8-offline.json' with {type:'json'}

function check(ok){if(!ok)throw Error('invalid_state')}
const root=realpathSync(fileURLToPath(new URL('.',import.meta.url)))
function outside(dir){
  const rel=relative(root,dir)
  check(isAbsolute(rel)||rel==='..'||rel.startsWith('..'+sep))
}
async function main([action,path,...rest]){
  check(['init','init-protected','serve','agent'].includes(action)&&path&&isAbsolute(path)&&!rest.length)
  const privateMode=action==='agent'
  if(privateMode)check(process.connected&&process.send)
  if(process.platform==='win32')check(/^[A-Za-z]:[\\/]/.test(path))
  const init=action.startsWith('init'),dir=resolve(path)
  const redirectUri='http://127.0.0.1:9876/callback'
  outside(dir)
  if(init){
    outside(realpathSync(resolve(dir,'..')))
    initialize(dir,create=>{
      const key=randomBytes(32)
      try{
        if(action==='init-protected')create('synthetic.dpapi',localKey(key,true))
        else create('synthetic.key',key)
        create('settings.json',JSON.stringify(defaults,null,2)+'\n')
        create('queue.sqlite','')
        const instance=openV8({config:defaults,path:join(dir,'queue.sqlite'),key,
          verify:()=>null,deliver:()=>null,oauth:{redirectUri,consent:()=>false}})
        instance.close()
      }finally{key.fill(0)}
    })
    console.log('initialized')
    return
  }
  outside(realpathSync(dir))
  check(lstatSync(dir).isDirectory()&&!readdirSync(dir).includes('.initializing'))
  const names=readdirSync(dir),protectedKey=names.includes('synthetic.dpapi')
  check(protectedKey!==names.includes('synthetic.key'))
  const keyFile=join(dir,protectedKey?'synthetic.dpapi':'synthetic.key'),cfg=join(dir,'settings.json'),db=join(dir,'queue.sqlite')
  for(const file of [keyFile,cfg,db]){
    const st=lstatSync(file)
    check(st.isFile()&&st.nlink===1)
    if(file===keyFile)check(protectedKey?st.size>32&&st.size<=4096:st.size===32)
    if(file===cfg)check(st.size<=4096)
    if(file===db)check(st.size>=4096)
  }
  const config=JSON.parse(readFileSync(cfg,'utf8'))
  // Keep the public CLI profile synthetic. Only timing and capacity are tunable.
  for(const [name,value] of Object.entries(defaults)){
    if(typeof value==='string')check(config[name]===value)
  }
  let approval
  function consent(request){
    const fields=['client_id','redirect_uri','resource','response_type','code_challenge_method','code_challenge','scope','state']
    const digest=createHash('sha256').update(JSON.stringify(fields.map(k=>request[k]))).digest('hex')
    if(approval?.digest!==digest||performance.now()>=approval.until)return false
    approval=null
    return true
  }
  // Child-only control channel. No outbound requests. MCP cannot obtain the grant.
  const key=protectedKey?localKey(readFileSync(keyFile),false):readFileSync(keyFile)
  let server,agent
  const grant=Symbol()
  const notify=m=>{if(process.connected)process.send(m,()=>{})}
  const verify=g=>privateMode&&g===grant?{...config,subject:config.owner,
    scopes:['agent','dispatch','bridge'],expiresAt:Date.now()+60000}:null
  try{
    server=openV8({config,path:db,key,verify,oauth:{redirectUri,consent},onChange:()=>agent?.wake(),
      deliver:({body})=>{
        const {challenge,eventId}=JSON.parse(body)
        if(privateMode&&eventId)notify({type:'synthetic-event',eventId})
        return {status:200,challenge}
      }})
  }finally{key.fill(0)}
  let listener
  try{
    listener=await listenV8({server})
    const input=createInterface({input:process.stdin,terminal:false})
    const stop=()=>input.close()
    process.on('SIGINT',stop)
    process.on('SIGTERM',stop)
    try{
      if(privateMode){
        agent=agentHost({server,grant,config,notify})
        process.once('disconnect',stop)
        process.on('message',async({seq,request})=>{
          try{
            if(request?.op==='approve'){
              check(typeof request.digest==='string'&&/^[a-f0-9]{64}$/.test(request.digest))
              approval={digest:request.digest,until:performance.now()+30000}
              notify({seq,value:true})
            }else notify({seq,value:await agent.call(request)})
          }catch{notify({seq,failed:true})}
        })
        notify({seq:0,value:{url:listener.url,client:config.client,redirectUri,pid:process.pid}})
        agent.wake()
      }
      console.log(JSON.stringify({url:listener.url,client:config.client,redirectUri}))
      for await(const line of input){
        if(line==='stop')break
        if(!/^approve [a-f0-9]{64}$/.test(line))break
        approval={digest:line.slice(8),until:performance.now()+30000}
        console.log('armed')
      }
    }finally{
      input.close()
      process.stdin.pause()
      process.off('SIGINT',stop)
      process.off('SIGTERM',stop)
    }
  }finally{
    try{await agent?.close();await listener?.close()}finally{
      server.close()
      if(listener&&privateMode&&process.connected)process.disconnect()
    }
  }
}
main(process.argv.slice(2)).catch(e=>{
  const safe=/^(?:partial_instance|invalid_port|key_spawn_(?:EPERM|EACCES|ENOENT|ETIMEDOUT|ENOBUFS|failed)|key_interrupted|key_unavailable)$/
  const reason=safe.test(e.message)?e.message:e.code==='EADDRINUSE'?'issuer_port_busy':'local_service_failed'
  console.error(reason)
  if(process.connected)process.send({startupError:reason},()=>{if(process.connected)process.disconnect()})
  process.exitCode=1
})
