import { runAgentLoopContinue } from '@earendil-works/pi-agent-core';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { getBuiltinModel } from '@earendil-works/pi-ai/providers/all';
import { turn as step, runReady as schedule } from './turn.mjs';

const model = getBuiltinModel('openai','gpt-4.1');
const text = value => ({type:'text',text:value});
export const call = (id,name,args={}) => ({type:'toolCall',id,name,arguments:args});
export const result = value => ({content:[text(value)],details:{}});
export const rejected = reason => ({stopReason:'error',errorMessage:reason,content:[]});
export const truncated = content => ({stopReason:'length',content});
const user = body => ({role:'user',content:body,timestamp:1});
function reply(content) {
  const stopReason = content.some(c=>c.type==='toolCall') ? 'toolUse' : 'stop';
  return {role:'assistant',api:model.api,provider:model.provider,model:model.id,content,stopReason,
    timestamp:2,usage:{input:1,output:1,totalTokens:2,cacheRead:0,cacheWrite:0,
      cost:{input:0,output:0,total:0,cacheRead:0,cacheWrite:0}}};
}
function expand({id,...r}) {
  if (r.kind !== 'response' || r.interrupted)
    return [user(JSON.stringify({id,...r}))];
  const items = r.calls.map(c=>call(c.id,c.name,c.args));
  return [reply([text(id+' '+r.body),...items]), ...r.calls.map(c=>({
    role:'toolResult',toolCallId:c.id,toolName:c.name,content:[text(c.result.text)],
    isError:c.status === 'error',timestamp:3,
  }))];
}

// Only this adapter understands Pi message types. The lab uses text-only tools.
async function execute(io,output,tools,instructions='') {
  const {branch}=io;
  const input=io.records.flatMap(expand);
  const transcript = [{role:'system',content:'当前分支 '+branch+' '+instructions,timestamp:0},...input];
  const events = [];
  let requests = 0, failure, requestInstructions;
  const wrapped = tools.map(tool=>({...tool, async execute(cid,...args) {
    await io.startCall(cid);
    if (io.signal.aborted) throw Error('cancelled');
    return tool.execute(cid,...args);
  }}));
  await runAgentLoopContinue({messages:transcript,tools:wrapped},{
    model,convertToLlm:xs=>xs,toolExecution:'parallel',finishTurn:()=>({action:'end'}),
  },async event=>{
    events.push(event.type);
    if (event.type==='message_end' && event.message.role==='assistant') {
      const reason = event.message.stopReason;
      if (['length','error','aborted'].includes(reason))
        failure = {reason,description:event.message.errorMessage};
      const calls=event.message.content.filter(c=>c.type==='toolCall')
        .map(c=>({id:c.id,name:c.name,args:c.arguments}));
      const body=event.message.content.filter(c=>c.type==='text').map(c=>c.text).join('');
      if (calls.length || body) await io.respond(body,calls);
    }
    if (event.type==='tool_execution_end' && !failure) {
      const blocks=event.result.content;
      if (blocks.some(b=>b.type!=='text')) throw Error('non_text_fixture');
      await io.finishCall(event.toolCallId,{text:blocks.map(b=>b.text).join('')},event.isError);
    }
  },io.signal,(_model,context)=>{
    if (++requests !== 1) throw Error('unexpected extra request');
    requestInstructions = context.messages.find(m=>m.role==='system')?.content;
    const stream=createAssistantMessageEventStream();
    const message=output.stopReason ? {...reply(output.content),...output}
      : reply(typeof output==='string' ? [text(output)] : output);
    stream.push({type:'start',partial:{...message,content:[]}});
    if (message.stopReason==='error') stream.push({type:'error',reason:'error',error:message});
    else stream.push({type:'done',reason:message.stopReason,message});
    return stream;
  });
  return {failure,report:{input,requests,events,requestInstructions}};
}

export function turn(tree,branch,output,tools=[],action='normal',instructions='') {
  return step(tree,branch,io=>execute(io,output,tools,instructions),action);
}
export function runReady(tree,output,tools=[]) {
  return schedule(tree,io=>execute(io,output(io.branch),tools));
}
