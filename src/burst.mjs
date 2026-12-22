// Group adjacent text messages only within a single verified route.
// The deadline is fixed at the first message. Never extend it on arrival.
export function group(messages,windowMs=2200){
  const groups=[]
  if(!Number.isSafeInteger(windowMs)||windowMs<0)throw Error('window')
  let last=-1
  for(const m of messages){
    if(!Number.isSafeInteger(m.at)||m.at<last||typeof m.text!=='string'||!m.text.trim()||m.text.length>500||
       ![m.adapter,m.account,m.peer,m.source].every(v=>typeof v==='string'&&v.length))throw Error('invalid')
    last=m.at
    const route=JSON.stringify([m.adapter,m.account,m.peer])
    const g=groups.at(-1)
    if(g&&g.route===route&&m.at<g.release&&g.text.length+1+m.text.length<=500){
      g.parts.push(m)
      g.text+='\n'+m.text
    }else groups.push({route,release:m.at+windowMs,parts:[m],text:m.text})
  }
  return groups
}
