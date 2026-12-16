// Five example commits. Entry bodies are synthetic. Only the envelope is a Core contract.
import type { Commit } from '../../design/core/contract.ts'

type Entry = Commit['put'][number]
const entry = (table: Entry['table'], key: string, value: Entry['value']): Entry => ({table,key,value})
const commit = (version: number, put: Entry[], remove: Commit['remove']=[], events: Commit['events']=[]): Commit =>
  ({sessionId:'study', format:1, baseVersion:version-1, version, changeId:'c'+version, put, remove, events})
const node = (key: string, prev: string|null, record: string) => entry('nodes',key,{prev,record})
const queued = {messageId:'M1',to:'B',actor:'user',state:'queued'} as const
const written = {...queued,state:'written',receivedAt:{branch:'B',record:'R3',source:'receipt'}} as const
export const changes: Commit[] = [
  commit(1,[entry('branches','A',{tip:null,queue:[]})]),
  commit(2,[
    entry('records','R1',{text:'原日志 E104'}),node('N1',null,'R1'),
    entry('records','R2',{text:'结论'}),node('N2','N1','R2'),
    entry('branches','A',{tip:'N2',queue:[]}),entry('sources','old',{branch:'A',end:'N2'}),
  ]),
  commit(3,[
    entry('branches','B',{tip:'N2',origin:'old',queue:['M1']}),
    entry('deliveries','M1',{...queued,text:'查证'}),entry('operations','fork',{branch:'B',message:'M1'}),
    entry('views','transient',{expires:4}),
  ],[],[{type:'deliveryChanged',delivery:queued}]),
  commit(4,[
    entry('records','R3',{text:'查证',messageId:'M1'}),node('N3','N2','R3'),
    entry('sources','receipt',{branch:'B',end:'N3'}),entry('deliveries','M1',{...written,text:'查证'}),
    entry('branches','B',{tip:'N3',origin:'old',queue:[],active:'E1'}),
    entry('executions','E1',{owner:'B',input:'N3'}),
  ],[{table:'views',key:'transient'}],[
    {type:'recordChanged',recordId:'R3'},{type:'deliveryChanged',delivery:written},
    {type:'executionChanged',branchId:'B',executionId:'E1',phase:'registered'},
  ]),
  commit(5,[
    entry('records','S1',{text:'排查摘要',source:'replaced'}),
    entry('sources','replaced',{branch:'A',first:'N1',last:'N1',end:'N2'}),
    node('N4',null,'S1'),node('N5','N4','R2'),entry('branches','A',{tip:'N5',queue:[]}),
    entry('replacements','C1',{before:'N2',after:'N5',record:'S1'}),
  ]),
]
