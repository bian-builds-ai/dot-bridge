// Synthetic subset only. No Slack workspace, SDK or network access.
export const binding=Object.freeze({adapter:'slack-dm-fixture',account:'team-demo',peer:'user-demo'})
const channel='dm-demo'
export function message(id,text){
  return {type:'event_callback',team_id:binding.account,event_id:id,
    event:{type:'message',channel_type:'im',channel,user:binding.peer,text}}
}
export function slackDM(outbox){
  return {
    name:binding.adapter,
    decode(raw){
      const e=raw?.event
      if(raw?.type!=='event_callback'||raw.team_id!==binding.account||
        e?.type!=='message'||e.channel_type!=='im'||e.channel!==channel||
        e.user!==binding.peer||e.bot_id!=null||e.subtype!=null||e.thread_ts!=null||
        e.files!=null||e.attachments!=null||e.hidden)return null
      return {...binding,source:raw.event_id,kind:'friend',direction:'inbound',text:e.text}
    },
    async send(row,bound){
      if(bound.account!==binding.account||bound.peer!==binding.peer||row.peer!==bound.peer)throw Error('bad_target')
      outbox.push({channel,text:row.answer})
      return 'fixture-'+outbox.length
    }
  }
}
