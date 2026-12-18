// Exercise the actual Pi loop and provider serializers without a provider account.
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { runAgentLoopContinue } from '@earendil-works/pi-agent-core';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { getBuiltinModel } from '@earendil-works/pi-ai/providers/all';
import { stream as responses } from '@earendil-works/pi-ai/api/openai-responses';
import { stream as messages } from '@earendil-works/pi-ai/api/anthropic-messages';
import { definitions } from '../design/core/tools.mjs';

let fetches = 0;
globalThis.fetch = async () => { fetches++; throw Error('offline'); };
const request = () => [{role:'system', content:'当前会话分支 A', timestamp:1},
  {role:'user', content:'查看原文', timestamp:2}];
async function capture(model, make, context) {
  let payload;
  const output = await make(model, context, {
    apiKey:'fixture', fetch:globalThis.fetch, maxRetries:0,
    onPayload: p => { payload = structuredClone(p); throw Error('captured'); }
  }).result();
  assert.ok(payload, output.errorMessage);
  return payload.tools ?? [];
}
const old = {first:'R1',last:'R2'};
const area = {on:{current:'A'},span:old};
const valid = [
  ['list_trees_branches',{}],
  ['read_tree',{target:{record:'R42',result:'a',offset:30,length:2}}],
  ['search_tree',{term:'E104',scope:{range:area},references:true}],
  ['ask_context',{question:'结论是什么？',range:{on:{contextOf:'R4#1'},through:'R3'}}],
  ['fork_trees_branch',{from:{source:'R4#1',record:'R3'},task:'核对'}],
  ['send_to_trees_branch',{to:'B',message:{text:'请确认'}}],
  ['check_delivery',{messageId:'M4'}],
  ['compress_context',{selection:old,operation:{focus:'保留限制'}}],
  ['read_tree',{target:{cursor:'p2'}}],
  ['read_tree',{target:{path:{source:'R3#1'}}}],
  ['read_tree',{target:{locations:'R2',branch:'C'}}],
  ['read_tree',{target:{sharedAt:{current:'A',record:'R1'}}}],
  ['read_tree',{target:{around:{source:'R7#1',record:'R2'},before:1,after:2}}],
  ['ask_context',{question:'谁提出的？',range:{compression:{previousOf:'S1'},full:true,part:old}}],
  ['ask_context',{question:'有哪些要求？',range:{originalOf:'S1',part:old}}],
  ['read_tree',{target:{range:{compression:{latest:'self'}}}}],
  ['fork_trees_branch',{from:{response:'this'}}],
  ['fork_trees_branch',{from:{start:'B'}}],
  ['send_to_trees_branch',{to:'B',message:{range:area,focus:'约束'}}],
  ['compress_context',{selection:old,operation:{mode:'omit'}}],
];
const invalid = [
  ['fork_trees_branch',{from:{current:'A',source:'R4#1',record:'R1'}}],
  ['fork_trees_branch',{from:{record:'R1'}}],
  ['send_to_trees_branch',{to:'B',from:'C',message:{text:'越权'}}],
  ['send_to_trees_branch',{to:'B',message:{text:'选择',range:area}}],
  ['list_trees_branches',{sessionId:'伪造'}],
  ['read_tree',{target:{result:'a',offset:1,length:5}}],
  ['read_tree',{target:{record:'R1',cursor:'p2'}}],
  ['read_tree',{target:{record:'R1',result:'a',offset:-1,length:1}}],
  ['ask_context',{question:'   ',range:area}],
  ['ask_context',{question:'没有范围'}],
  ['ask_context',{question:'最近一次',range:{compression:{latest:'B'}}}],
  ['check_delivery',{messageId:'M2',branch:'B'}],
  ['compress_context',{selection:old,operation:{mode:'omit',focus:'禁止混用'}}],
  ['compress_context',{selection:{...old,source:'R4#1'}}],
  ['compress_context',{selection:{response:'this'}}], // valid only when alone
  ['send_to_trees_branch',{to:123,message:{text:'不能把数字自动改成字符串'}}],
];
function fixture(model,calls) {
  const message = {role:'assistant',api:model.api,provider:model.provider,model:model.id,
    timestamp:3,content:calls,stopReason:'toolUse',usage:{input:1,output:1,totalTokens:2,
      cacheRead:0,cacheWrite:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};
  const stream=createAssistantMessageEventStream();
  stream.push({type:'start',partial:{...message,content:[]}});
  stream.push({type:'done',reason:message.stopReason,message});
  return stream;
}
async function check(model,make,allowed,rejected) {
  const calls = [...allowed,...rejected].map(([name,args],i)=>
    ({type:'toolCall',id:'call_'+i,name,arguments:structuredClone(args)}));
  const entered = new Map(), blocked = new Map();
  const tools = definitions.map(def=>({...def,label:def.name,
    async execute(id,args) {
      assert.ok(!entered.has(id));
      entered.set(id,[def.name,args]);
      return {content:[{type:'text',text:JSON.stringify({id})}],details:{}};
    }
  }));
  let requests=0;
  const result=await runAgentLoopContinue({messages:request(),tools},{
    model,convertToLlm:xs=>xs,finishTurn:()=>({action:'end'}),
    beforeToolCall({assistantMessage,toolCall,args}) {
      const group=assistantMessage.content.filter(c=>c.type==='toolCall');
      const selection=args.selection;
      let reason;
      if (!isDeepStrictEqual(toolCall.arguments,args)) reason='coercion';
      else if (toolCall.name==='compress_context' && group.length>1 &&
        (selection.response==='this'||selection.through==='this')) reason='batch';
      if (reason) {
        blocked.set(toolCall.id,reason);
        return {block:true,reason};
      }
    }
  },()=>{},undefined,async(m,context)=>{
    requests++;
    assert.equal(context.messages.at(-1).role,'system');
    assert.equal(context.messages.at(-1).toolsAdded.length,8);
    const declared=await capture(m,make,context);
    assert.deepEqual(declared.map(d=>({name:d.name,description:d.description,
      parameters:d.parameters??d.input_schema})),definitions);
    return fixture(m,calls);
  });
  assert.equal(requests,1);
  const results=result.filter(r=>r.role==='toolResult');
  assert.deepEqual(results.map(r=>r.toolCallId),calls.map(c=>c.id));
  assert.equal(entered.size,allowed.length);
  for (const [i,r] of results.entries()) {
    const id=calls[i].id;
    assert.equal(r.isError,i>=allowed.length,JSON.stringify(calls[i]));
    if (i<allowed.length) {
      assert.deepEqual(entered.get(id),allowed[i]);
      assert.deepEqual(JSON.parse(r.content[0].text),{id});
    } else assert.ok(!entered.has(id));
  }
  if (rejected.length) {
    assert.equal(blocked.get(calls.at(-2).id),'batch');
    assert.equal(blocked.get(calls.at(-1).id),'coercion');
    assert.equal(calls.at(-1).arguments.to,123);
  }
}
for (const [model,make] of [[getBuiltinModel('openai','gpt-4.1'),responses],
  [getBuiltinModel('anthropic','claude-sonnet-4-6'),messages]]) {
  // Negative control. These two low-level entry points consume a transcript.
  assert.equal((await capture(model,make,{messages:request(),tools:definitions})).length,0);
  await check(model,make,valid,invalid);
  await check(model,make,[['compress_context',{selection:{first:'R2',through:'this'}}]],[]);
  console.log(model.api,'8 tools,',valid.length+1,'allowed,',invalid.length,'rejected');
}
assert.equal(fetches,0);
console.log('PASS. Network calls:',fetches);
