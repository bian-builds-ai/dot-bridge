// Shared across every client in the same process, including status and cleanup.
export function guardedRequest(request,gate={}){
 return async function run(op){
   if(gate.reason)throw Error(gate.reason)
   if(!['status','query','submit','forget'].includes(op?.op))throw Error('not_allowed')
   let response
   try{response=await request(op)}catch(e){throw Error(gate.reason||e.message)}
   if(gate.reason)throw Error(gate.reason)
   if([401,403,429].includes(response.status)||response.status>=300&&response.status<400){
     gate.reason='review_required'
     gate.cause=response.status===429?'rate_limited':response.status>=400?'auth':'redirect'
     throw Error(response.status===429?'rate_limited':'review_required')
   }
   return response
 }
}
