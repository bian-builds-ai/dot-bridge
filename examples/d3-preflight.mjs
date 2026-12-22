// Private side only. Does not run tunnel-client or make an external request.
import {startLocalAgent} from '../index.mjs'

let agent
function check(ok){if(!ok)throw Error('preflight_failed')}
try{
  agent=await startLocalAgent(process.argv[2])
  const {url}=agent.info
  check(/^http:\/\/127\.0\.0\.1:\d{5}\/mcp$/.test(url))
  const {origin}=new URL(url)
  async function get(path,options){
    const response=await fetch(origin+path,{...options,redirect:'error',signal:AbortSignal.timeout(4000)})
    return response
  }
  const r=await get('/mcp',{method:'POST'})
  const meta='/.well-known/oauth-protected-resource/mcp'
  check(r.status===401&&r.headers.get('www-authenticate')?.includes('resource_metadata="'+origin+meta+'"'))
  const resource=await (await get(meta)).json()
  check(resource.resource===url&&resource.authorization_servers?.[0]===origin)
  const auth=await (await get('/.well-known/oauth-authorization-server')).json()
  check(auth.issuer===origin&&auth.authorization_response_iss_parameter_supported===true)
  for(const path of ['/agent','/submit','/take','/confirm','/approve']){
    const response=await get(path)
    check(response.status===404)
    await response.body?.cancel()
  }
  check((await agent.call({op:'status'})).state==='inactive')
  console.log('PASS private MCP boundary and IPC isolation; synthetic issuer only; tunnel not connected')
}catch{
  console.error('preflight_failed: use a fresh, stopped synthetic profile')
  process.exitCode=1
}finally{if(agent&&await agent.close()!==0)process.exitCode=1}
