import {requireThat} from './security.mjs'

// Receiver-side utility for local subscribers. ChatGPT schedules its own refresh.
// renew() must repeat the same subscription and return its MCP result.
export function scheduleRenewal(initial,renew,{clock=Date.now,monotonic=()=>performance.now(),
  notify=()=>{},schedule=setTimeout,cancel=clearTimeout}={}){
  let timer,stopped=false,deadline,wall,failures=0
  const controller=new AbortController()
  function report(state){Promise.resolve().then(()=>notify(state)).catch(()=>{})}
  function stop(state='stopped'){
    if(stopped)return
    stopped=true
    cancel(timer)
    controller.abort()
    report(state)
  }
  const remaining=()=>Math.min(deadline-monotonic(),wall-clock())
  function arm(result){
    requireThat(typeof initial?.id==='string'&&initial.id&&result?.id===initial.id)
    const end=Date.parse(result.refreshBefore),ms=end-clock()
    requireThat(Number.isFinite(ms)&&ms>=1000&&ms<=86400000)
    wall=end
    deadline=monotonic()+ms
    failures=0
    timer=schedule(refresh,Math.floor(ms*0.75))
  }
  async function refresh(){
    if(stopped)return
    if(remaining()<=0)return stop('expired')
    timer=schedule(()=>stop('expired'),remaining())
    try{
      const result=await renew(controller.signal)
      if(stopped)return
      cancel(timer)
      if(remaining()<=0)return stop('expired')
      arm(result)
      report('renewed')
    }catch(e){
      cancel(timer)
      if(stopped)return
      const wait=500*2**failures++
      if(e?.message!=='transient'||failures>3||wait>=remaining())return stop('unavailable')
      timer=schedule(refresh,wait)
      report('retry')
    }
  }
  arm(initial)
  return ()=>stop()
}
