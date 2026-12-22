import {EventEmitter} from 'node:events'
export const binding={adapter:'qq-official-c2c',account:'fake-app',peer:'fake-openid'}
export function message(id,content){
  return {kind:'c2c',rawEventType:'C2C_MESSAGE_CREATE',senderId:binding.peer,
    author:{id:binding.peer},messageId:id,content,
    replyTarget:{scope:'c2c',targetId:binding.peer,msgId:id}}
}
export class FakeBot extends EventEmitter{
  constructor(db){
    super()
    this.db=db
    db.exec('CREATE TABLE IF NOT EXISTS fake_qq(msgId TEXT PRIMARY KEY,target TEXT,content TEXT,remote TEXT UNIQUE)')
  }
  async sendText(target,content){
    if(target.scope!=='c2c'||target.targetId!==binding.peer||!target.msgId||!content)throw Error('bad_request')
    const id='sim-ack-'+target.msgId
    this.db.prepare('INSERT INTO fake_qq VALUES(?,?,?,?)').run(target.msgId,target.targetId,content,id)
    return {id,timestamp:new Date().toISOString()}
  }
}
