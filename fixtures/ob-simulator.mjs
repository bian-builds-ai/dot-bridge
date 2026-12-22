export const binding=Object.freeze({adapter:'onebot11',account:'10001',peer:'10002'})
export function event(id,message,time=Math.floor(Date.now()/1000)){
  return JSON.stringify({time,self_id:10001,post_type:'message',message_type:'private',sub_type:'friend',
    message_id:id,user_id:10002,sender:{user_id:10002},message})
}
export class SimLink {
  connected=true
  account=binding.account
  constructor(db){
    this.db=db
    db.exec('CREATE TABLE IF NOT EXISTS ob_box(remote INTEGER PRIMARY KEY,echo TEXT UNIQUE,target TEXT,content TEXT)')
  }
  async request(frame){
    if(!this.connected)throw Error('disconnected')
    const {action,params:p,echo}=JSON.parse(frame)
    if(action!=='send_private_msg'||p.user_id!==10002||!Array.isArray(p.message)||p.message.length!==1||
      p.message[0].type!=='text'||typeof p.message[0].data.text!=='string'||!echo)throw Error('bad_frame')
    const r=this.db.prepare('INSERT INTO ob_box(echo,target,content) VALUES(?,?,?)').run(echo,String(p.user_id),p.message[0].data.text)
    return JSON.stringify({status:'ok',retcode:0,echo,data:{message_id:r.lastInsertRowid}})
  }
}
