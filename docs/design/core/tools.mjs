// Proposed JSON Schema for model-visible inputs. Session, initiator, node and operation IDs
// are never supplied by the model. The Core must separately resolve and authorize each target.
const value = { type:'string', pattern:'\\S' };
const literal = text => ({type:'string',enum:[text]});
const obj = (properties, required=Object.keys(properties)) =>
  ({ type:'object', properties, required, additionalProperties:false });
const one = (...anyOf) => ({anyOf}); // each object alternative rejects unrelated properties
const positions = [obj({current:value}),obj({source:value})];
const point = one(obj({current:value,record:value}),obj({source:value,record:value}));
const span = obj({first:value,last:value});
const path = one(...positions, obj({contextOf:value}));
const area = one(
  obj({on:path,span}), obj({on:path,through:value}),
  obj({source:value}), obj({originalOf:value,part:span},['originalOf']),
  obj({compression:one(obj({latest:literal('self')}),obj({at:value}),obj({previousOf:value})),
    full:{type:'boolean'},part:span},['compression'])
);
const read = one(
  obj({record:value,result:value},['record']),
  obj({locations:value,branch:value},['locations']),
  obj({sharedAt:point}), obj({around:point,before:{type:'integer',minimum:0},after:{type:'integer',minimum:0}}),
  obj({range:area}),obj({position:point}),obj({path}),
  obj({cursor:value}),obj({message:value}),obj({record:value,result:value,offset:{type:'integer',minimum:0},length:{type:'integer',minimum:1}})
);
const currentResponse = obj({response:literal('this')});
const inputRange = one(span, obj({first:value,through:literal('this')}), currentResponse);
const summary = obj({mode:literal('summary'),focus:value},[]);
const operation = one(summary,obj({mode:literal('omit')}));
const ids = {type:'array',items:{...value,maxLength:128},maxItems:20,uniqueItems:true};
const direct = [
  obj({text:value,attachments:ids},['text']),
  obj({text:{type:'string'},attachments:{...ids,minItems:1}},['attachments'])
];
const files = 'attachments 只传当前工作区已有附件的 ID 数组，从消息头或 read_tree 取得。最多 20 个不同 ID，每个文件不超过 16 MiB。不可传路径或 base64。';
const schema=(name,description,parameters)=>({name,description,parameters});
export const definitions=[
  schema('list_trees_branches','查全部或指定的会话分支，含空分支与分叉来源，current 为 true 的是调用分支。',obj({branch:value},[])),
  schema('read_tree','读记录、路径、位置、范围、共享分支或指定记录的结果片段。target.message 用于读取已接收的超限 Agent 消息原文引用，传 messageId。offset 从 0 起，按 Unicode 码点计。所有查询的续读只传原游标。',obj({target:read})),
  schema('search_tree','按关键词查会话、路径或区间。局部搜索可包含引用原文。',
    obj({term:value,scope:one(literal('session'),path,obj({range:area})),references:{type:'boolean'}},['term','scope'])),
  schema('ask_context','仅按选区原文回答，列出依据或说明缺口。独立调用一次模型。',
    obj({question:value,range:area})),
  schema('fork_trees_branch','从起点、指定位置或本次响应创建会话分支。task 可用字符串，或含 text、attachments 至少一项的对象。无任务不会启动。'+files,
    obj({from:one(obj({start:value}),point,currentResponse),name:value,task:one(value,...direct)},['from'])),
  schema('send_to_trees_branch','向另一会话分支发送 message.text、message.attachments 或两者。也可从本分支已结束的连续记录生成摘要发送，摘要不能附文件。成功只表示已投递。'+files,
    obj({to:value,message:one(...direct,obj({range:area,focus:value},['range']))})),
  schema('check_delivery','查本分支通过工具投递的消息，不查询其他分支的队列正文。receivedAs 为 reference 时正文按引用分页读取，附件仍保留。',obj({messageId:value})),
  schema('compress_context','只替换本分支所选连续记录。默认摘要，focus 只提示重点。已结束记录以本轮输入为背景。明确 omit 则直接省略。含本次响应时摘要只取选区中调用前已生成的内容，两种方式均须为最后且单独的调用，无其他调用在途。替换成功后先写回原响应再结束它，本分支下轮使用新路径，共享方仍见原响应。',
    obj({selection:inputRange,operation},['selection'])),
];
