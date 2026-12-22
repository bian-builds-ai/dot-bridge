// The platform owns the webhook. Observing a lease must never extend it locally.
export class Health{
 constructor(call,clock=Date.now){
   this.call=call;this.clock=clock
   this.next=0;this.expiry=0;this.failures=0;this.renewals=0;this.gaps=0;this.reason='checking'
 }
 get ready(){return this.reason==='ready'&&this.clock()<this.expiry}
 get remaining(){return Math.max(0,Math.floor((this.expiry-this.clock())/1000))}
 check(force=false){
   if(this.flight)return this.flight
   if(!force&&this.clock()<this.next)return Promise.resolve()
   this.flight=this.poll().finally(()=>{this.flight=null})
   return this.flight
 }
 async poll(){
   try{
     const s=await this.call({op:'status'})
     const now=this.clock()
     if(s.state!=='ready'||!Number.isSafeInteger(s.expires)||s.expires<=now){
       this.reason='subscription'
       this.next=now+10000
       return
     }
     if(this.expiry&&s.expires>this.expiry&&s.updates>this.updates){
       this.renewals+=s.updates-this.updates
       this.gaps+=Math.max(0,s.gaps-this.lastGaps)
     }
     this.expiry=s.expires;this.updates=s.updates;this.lastGaps=s.gaps
     this.reason='ready';this.failures=0
     this.next=now+Math.min(60000,Math.max(4000,Math.floor((s.expires-now)/4)))
   }catch(e){
     this.failures++
     this.reason=e.message==='transient'?'network':'auth'
     this.next=this.clock()+Math.min(30000,2000*2**Math.min(this.failures,4))
   }
 }
 invalidate(){
   this.reason='network'
   this.next=this.clock()+2500
 }
}
