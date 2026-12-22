// Synthetic SDK-shaped envelope. No QQ client or SDK is loaded.
export const binding={adapter:'mock-c2c',account:'sim-bot',peer:'sim-peer'}
export function normalize(event){
  if(event?.kind!=='c2c'||event.rawEventType!=='C2C_MESSAGE_CREATE'||event.groupOpenid||
     event.author?.id!==event.senderId||event.senderId===event.botId||event.outgoing||
     event.attachments?.length)return null
  return {adapter:binding.adapter,account:event.botId,peer:event.senderId,kind:'friend',
          direction:'inbound',source:event.messageId,text:event.content}
}
export function sample(id,content){
 return {kind:'c2c',rawEventType:'C2C_MESSAGE_CREATE',botId:binding.account,senderId:binding.peer,author:{id:binding.peer},messageId:id,content}
}
