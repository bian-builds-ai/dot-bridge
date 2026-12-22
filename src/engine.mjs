// Preserve the original constructor for callers supplying a OneBot link.
import {CoreEngine} from './core.mjs'
import {onebotProtocol} from './onebot11.mjs'
export {policy} from './core.mjs'

export class Engine extends CoreEngine {
  constructor(binding,link,call,notify,options){
    super({binding,protocol:onebotProtocol(link,binding),call,notify,options})
    this.link=link
  }
}
