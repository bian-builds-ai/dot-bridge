// Boundary: authenticated @tencent-connect/qqbot-nodejs client, bound to one app.
export function official(bot,appId){
  if(!appId || typeof bot?.sendText!=='function')throw Error('invalid_client')
  return {
    name:'qq-official-c2c',
    decode(m,b){
      const t=m?.replyTarget
      if(b.account!==appId||m?.kind!=='c2c'||m.groupOpenid||m.outgoing||
        (m.rawEventType!=null && m.rawEventType!=='C2C_MESSAGE_CREATE')||
        (m.author?.id!=null && m.author.id!==m.senderId)||
        (m.attachments!=null && (!Array.isArray(m.attachments)||m.attachments.length))||
        t?.scope!=='c2c'||t.targetId!==m.senderId||t.msgId!==m.messageId||t.eventId!=null)return null
      return {adapter:this.name,account:appId,peer:m.senderId,source:m.messageId,
        kind:'friend',direction:'inbound',text:m.content}
    },
    async send(r,b){
      if(b.account!==appId||r.peer!==b.peer||!r.source)throw Error('bad_target')
      const ack=await bot.sendText({scope:'c2c',targetId:b.peer,msgId:r.source},r.answer)
      return ack?.id
    }
  }
}
export function listen(bot,adapter){
  const handler=(_ctx,msg)=>adapter.receive(msg)
  bot.on('message',handler)
  return ()=>bot.off('message',handler)
}
