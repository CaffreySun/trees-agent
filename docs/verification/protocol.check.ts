import { receive, type Command, type Cursor, type Frame } from '../design/server/contract.ts'

const route={sessionId:'study',epoch:'live'}
const cursor:Cursor={...route,version:7}
const command:Command={...route,operationId:'m',body:{kind:'send',to:'A',text:'继续'}}
const event:Frame={...route,type:'change',change:{sessionId:'study',changeId:'next',version:8,events:[
  {type:'recordChanged',recordId:'x'},
  {type:'recordChanged',recordId:'y'}
]}}
const check=(value:boolean)=>{if (!value) throw Error('subscription assertion failed')}
const seen:string[]=[]
function push(frame:Frame) {
  const action=receive(cursor,frame)
  if (frame.type==='change' && action==='apply') {
    for (const e of frame.change.events) if (e.type==='recordChanged') seen.push(e.recordId)
    cursor.version=frame.change.version
  }
  return action
}
check(push(event)==='apply')
check(push(event)==='discard')
check(seen.join(',')==='x,y')
check(push({...event,change:{...event.change,version:10}})==='reload')
check(push({...event,epoch:'restarted'})==='reload')
check(push({...event,sessionId:'other'})==='discard')
check(push({...event,change:{...event.change,sessionId:'other'}})==='reload')
check(push({...route,type:'reset',reason:'expired'})==='reload')
check(push({...route,type:'ready',version:8})==='live')
check(push({...route,type:'ready',version:9})==='reload')
check(push({...route,type:'preview',executionId:'e',recordId:'r',sequence:1,text:'片段'})==='preview')
check(command.operationId==='m' && cursor.version===8)
// @ts-expect-error client control must include the guard for the target execution
const unguarded:Command={...command,body:{kind:'stop',branch:'A'}}
// @ts-expect-error manual clients do not select arbitrary records
const badFork:Command={...command,body:{kind:'fork',from:{current:'A',record:'r'}}}

import type { Branch } from '../design/core/contract.ts'
import { recoveryOptions } from '../design/web/recovery.ts'
const branch:Branch={
  id:'B',name:'复核',model:'m',state:'stopped',tip:{branch:'B',record:'r',source:'p'},
  task:'interrupted',interruptedExecutionId:'failed',queueMode:'paused',queue:['u','m'],pending:[],
  actions:[{kind:'continue',guard:'current-progress'},{kind:'drain',guard:'current-queue'}]
}
const options=recoveryOptions(branch,true)
check(options.length===2 && !options[0].firstBatch.length && options[1].firstBatch.join(',')==='u,m')
check(!recoveryOptions(branch,false).length)
const waiting:Branch={...branch,task:'none',executionId:'shared',initiator:'A',interruptedExecutionId:undefined,
  actions:[{kind:'drain',guard:'still-waiting'}]}
const available=recoveryOptions(waiting,true)
check(available.length===1 && available[0].action.kind==='drain' && available[0].explanation.includes('等共享响应'))
check(!recoveryOptions({...branch,actions:[]},true).length)
