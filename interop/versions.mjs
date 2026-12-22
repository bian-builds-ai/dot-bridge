// Diagnostic matrix only. OAuth is pre-authorized to isolate transport negotiation.
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {oauthDemo} from '../fixtures/oauth-demo.mjs'

const load=createRequire(resolve(process.argv[2]??'interop','package.json'))
const {Client,StreamableHTTPClientTransport}=load('@modelcontextprotocol/client')
const d=await oauthDemo()
try{
  const {access_token}=await d.login('discover')
  for(const mode of ['legacy','auto',{pin:'2026-07-28'}]){
    const trace=[]
    const client=new Client({name:'version-probe',version:'1'},{
      capabilities:{},...(mode==='legacy'?{}:{versionNegotiation:{mode,probe:{timeoutMs:3000}}})
    })
    const transport=new StreamableHTTPClientTransport(new URL(d.resource),{
      requestInit:{headers:{authorization:'Bearer '+access_token}},
      async fetch(url,init){
        if(String(url)!==d.resource)throw Error('outside_probe')
        const res=await fetch(url,{...init,redirect:'error',signal:AbortSignal.timeout(5000)})
        const method=init.method==='POST'?JSON.parse(init.body).method:init.method
        const version=new Headers(init.headers).get('mcp-protocol-version')
        trace.push([method,version,res.status])
        return res
      }
    })
    let result
    try{
      await client.connect(transport)
      result=(await client.listTools()).tools.length===2?'tools_ok':'unexpected_tools'
    }catch(e){result=e.constructor.name}
    finally{await client.close()}
    console.log(JSON.stringify({mode,result,trace}))
    if(!trace.length||mode==='legacy'&&result!=='tools_ok')process.exitCode=1
  }
}finally{await d.close()}
