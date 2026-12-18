// Run Pi's provider request builders and SSE parsers. Every fetch is answered in memory.
import assert from 'node:assert/strict';
import { runAgentLoopContinue } from '@earendil-works/pi-agent-core';
import { getBuiltinModel } from '@earendil-works/pi-ai/providers/all';
import { stream as responses } from '@earendil-works/pi-ai/api/openai-responses';
import { stream as messages } from '@earendil-works/pi-ai/api/anthropic-messages';
import { definitions } from '../design/core/tools.mjs';

let external = 0;
globalThis.fetch = async () => { external++; throw Error('offline'); };
const params={to:'B',message:{text:'核对📝编号'}};
const name='send_to_trees_branch', id='call_delivery';
const receipt={messageId:'M4',to:'B',state:'queued',sentAt:'R6#1'};
const args=JSON.stringify(params);
function frames(model,cut) {
  const parts=[args.slice(0,8),args.slice(8)];
  if (model.api==='openai-responses') {
    const item={type:'function_call',id:'fc_1',name,call_id:id,arguments:args};
    return [
      {type:'response.created',response:{id:'resp_1',status:'in_progress'}},
      {type:'response.output_item.added',output_index:0,item:{...item,arguments:''}},
      ...parts.map(delta=>({type:'response.function_call_arguments.delta',output_index:0,delta})),
      {type:'response.function_call_arguments.done',output_index:0,arguments:args},
      {type:'response.output_item.done',output_index:0,item},
      ...(cut ? [] : [{type:'response.completed',response:{id:'resp_1',status:'completed',output:[item]}}]),
    ];
  }
  return [
    {type:'message_start',message:{id:'msg_1',model:model.id,role:'assistant',content:[],usage:{input_tokens:1,output_tokens:0}}},
    {type:'content_block_start',index:0,content_block:{type:'tool_use',id,name,input:{}}},
    ...parts.map(partial_json=>({type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json}})),
    {type:'content_block_stop',index:0},
    {type:'message_delta',delta:{stop_reason:'tool_use'},usage:{output_tokens:1}},
    ...(cut ? [] : [{type:'message_stop'}]),
  ];
}
function response(events) {
  const data=events.map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join('');
  const bytes=new TextEncoder().encode(data);
  const inside=Buffer.from(bytes).indexOf('📝')+1;
  assert.ok(inside>1);
  return new Response(new ReadableStream({ start(controller) {
    // Deliberately split a multibyte character and the event separator.
    for (const chunk of [bytes.slice(0,inside),bytes.slice(inside,-1),bytes.slice(-1)])
      controller.enqueue(chunk);
    controller.close();
  }}),{headers:{'Content-Type':'text/event-stream'}});
}
const history=()=>[{role:'system',content:'当前会话分支 A',timestamp:1},{role:'user',content:'交代任务',timestamp:2}];
const options={apiKey:'sk-test-fixture',maxRetries:0,disableContinuation:true,cacheRetention:'none'};
async function check(model,make,cut) {
  const captured=[], calls=[];
  const tools=definitions.map(d=>({...d,label:d.name,async execute(callId,parameters){
    calls.push({name:d.name,callId,parameters});
    return {content:[{type:'text',text:JSON.stringify(receipt)}],details:{}};
  }}));
  const result=await runAgentLoopContinue({messages:history(),tools},
    {model,convertToLlm:xs=>xs,finishTurn:()=>({action:'end'})},()=>{},undefined,
    (m,context)=>make(m,context,{...options,fetch:async(_url,init)=>{
      captured.push(JSON.parse(init.body));
      return response(frames(model,cut));
    }}));
  const reply=result.find(x=>x.role==='assistant');
  assert.equal(captured.length,1,reply.errorMessage);
  assert.equal(captured[0].tools.length,8);
  if (cut) {
    assert.equal(reply.stopReason,'error',reply.errorMessage);
    assert.equal(calls.length,0);
    return;
  }
  assert.equal(reply.stopReason,'toolUse',reply.errorMessage);
  assert.deepEqual(calls,[{name,callId:reply.content[0].id,parameters:params}]);
  const outputs=result.filter(x=>x.role==='toolResult');
  assert.equal(outputs.length,1);
  assert.equal(outputs[0].toolCallId,calls[0].callId);
  assert.equal(outputs[0].isError,false);
  const next=[...history(),reply,...outputs];
  const nextRequests=[];
  const rejection=await runAgentLoopContinue({messages:next,tools},{model,convertToLlm:xs=>xs,finishTurn:()=>({action:'end'})},
    ()=>{},undefined,(m,ctx)=>make(m,ctx,{...options,fetch:async(_url,init)=>{
      nextRequests.push(JSON.parse(init.body));
      return Response.json({type:'error',error:{type:'invalid_request_error',message:'fixture rejection'}},{status:400});
    }}));
  assert.equal(nextRequests.length,1);
  assert.equal(rejection.find(x=>x.role==='assistant').stopReason,'error');
  const [body]=nextRequests;
  assert.equal(body.tools.length,8);
  const blocks=(body.input??body.messages).flatMap(i=>Array.isArray(i.content)?i.content:[i]);
  const call=blocks.filter(b=>['function_call','tool_use'].includes(b.type));
  const output=blocks.filter(b=>['function_call_output','tool_result'].includes(b.type));
  assert.equal(call.length,1);
  assert.equal(output.length,1);
  assert.equal(call[0].call_id??call[0].id,id);
  assert.equal(output[0].call_id??output[0].tool_use_id,id);
  const data=output[0].output??output[0].content;
  assert.deepEqual(JSON.parse(typeof data==='string'?data:data[0].text),receipt);
  assert.equal(calls.length,1);
}
// Two different executions may reuse a provider ID. Two foreign IDs can also
// be made identical by the serializer. Preserve the saved pair, vary only the copy.
async function replayIds(model,make,foreign) {
  const producer=foreign?{api:'fixture',provider:'fixture',id:'prior'}:model;
  const old=[1,2].map(i=>{
    const id=foreign?'x'.repeat(64)+i:'reused';
    return [
      {role:'user',content:'任务'+i,timestamp:1},
      {role:'assistant',api:producer.api,provider:producer.provider,model:producer.id,timestamp:2,
        content:[{type:'toolCall',id,name:'read_tree',arguments:{target:{record:'R'+i}}}],stopReason:'toolUse'},
      {role:'toolResult',toolCallId:id,toolName:'read_tree',timestamp:3,
        content:[{type:'text',text:'正文'+i}],isError:false},
    ];
  });
  const saved=structuredClone(old);
  for (const remap of [false,true]) {
    const copy=structuredClone(old);
    if (remap) copy.forEach(([,assistant,result],i)=>{
      assistant.content[0].id=result.toolCallId='trees_call_'+i;
    });
    let body;
    await make(model,{messages:copy.flat()},{...options,
      onPayload:p=>{body=structuredClone(p);throw Error('captured');}}).result();
    const blocks=(body.input??body.messages).flatMap(i=>Array.isArray(i.content)?i.content:[i]);
    const calls=blocks.filter(b=>['function_call','tool_use'].includes(b.type));
    const results=blocks.filter(b=>['function_call_output','tool_result'].includes(b.type));
    const ids=calls.map(c=>c.call_id??c.id);
    assert.equal(ids.length,2);
    assert.equal(new Set(ids).size,remap?2:1);
    assert.deepEqual(results.map(r=>r.call_id??r.tool_use_id),ids);
    assert.deepEqual(calls.map(c=>(c.input??JSON.parse(c.arguments)).target.record),['R1','R2']);
    assert.deepEqual(results.map(r=>r.output??r.content),['正文1','正文2']);
  }
  assert.deepEqual(old,saved);
}
for(const [model,make] of [[getBuiltinModel('openai','gpt-4.1'),responses],
  [getBuiltinModel('anthropic','claude-sonnet-4-6'),messages]]) {
  await check(model,make,false);
  await check(model,make,true);
  await replayIds(model,make,false);
  await replayIds(model,make,true);
  console.log(model.api,'complete once, replay paired, missing final event blocked, repeated and truncated IDs checked');
}

// A fallback lives outside the ordinary retry loop. Simulate the same rejection
// twice and compare the unrestricted adapter with a single-dispatch transport.
async function fallback(guard) {
  const model=getBuiltinModel('anthropic','claude-sonnet-4-6');
  const tool={label:'probe',name:'probe',description:'probe',
    parameters:{type:'object',properties:{},additionalProperties:false,required:[]},
    constrainedSampling:{type:'json_schema',strict:'prefer'},
    async execute(){ assert.fail('no tool should run'); }};
  const sent=[];
  let attempts=0;
  const result=await runAgentLoopContinue({messages:history(),tools:[tool]},
    {model,convertToLlm:xs=>xs,finishTurn:()=>({action:'end'})},()=>{},undefined,
    (m,ctx)=>messages(m,ctx,{...options,fetch:async(_url,init)=>{
      attempts++;
      if (guard && attempts>1) throw Error('second dispatch blocked');
      sent.push(JSON.parse(init.body).tools[0].strict??false);
      return Response.json({type:'error',error:{type:'invalid_request_error',
        message:'The compiled grammar is too large'}},{status:400});
    }}));
  assert.equal(attempts,2);
  assert.deepEqual(sent,guard?[true]:[true,false]);
  assert.equal(result.find(x=>x.role==='assistant').stopReason,'error');
  assert.ok(!result.some(x=>x.role==='toolResult'));
}
await fallback(false);
await fallback(true);
assert.equal(external,0);
console.log('Anthropic preferred strict fallback dispatched twice without guard, once with guard. External calls:',external);
