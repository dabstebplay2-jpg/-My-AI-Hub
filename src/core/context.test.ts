import { beforeEach,describe,expect,it,vi } from 'vitest';
import { request } from './native';
import { resolveModelContext,resetModelContextCache } from './model-context';
import { ContextCapacityError,estimateRequestTokens,fitRequestContext,toolHistorySummary } from './generation-policy';
import { streamChat,type ChatMessage,type StreamParams } from './providers/openai-compatible';
import { streamToolAgent } from './tool-agent';
import { relevantExcerpts } from './research/excerpts';
import { createResearchRunner,partialResearchAnswer,researchCoverageGaps } from './research/session';
import { DEFAULT_SETTINGS } from './types';
import { newExecution,restoreExecution,redactDiagnostic } from './execution';
import { restoreResearch } from './research/restore';
import type { executeTool } from './tools';
import type { ResearchReport,WebDocument } from './research/types';

vi.mock('./native',()=>({request:vi.fn()}));
const params:StreamParams={endpoint:'http://localhost:11434/api/chat',model:'qwen',protocol:'ollama',messages:[{role:'user',content:'Проверь API и Function Calling Ollama, LM Studio и llama.cpp'}]};
const native=(message:unknown)=>new Response(JSON.stringify({message,done:true})+'\n');
beforeEach(()=>{vi.resetAllMocks();resetModelContextCache();vi.spyOn(console,'debug').mockImplementation(()=>{});});
const page=(url:string,text='REST API /v1/chat/completions supports function calling and tool use.'):WebDocument=>({url,title:new URL(url).hostname+' tools API',text,headings:[],tables:[],pages:1,retrievedAt:'2026-11-13',status:'read'});
function runner(execute:typeof executeTool,prepared?:ResearchReport){
  return createResearchRunner({question:String(params.messages[0].content),history:[],mode:'smart',settings:()=>structuredClone(DEFAULT_SETTINGS),signal:new AbortController().signal,model:params,execute,directory:null,prepared,report:vi.fn()});
}
describe('context capacity and complete request budget',()=>{
  it('uses current allocation instead of architectural maximum and refreshes ps every request',async()=>{
    let allocation=16384;
    vi.mocked(request).mockImplementation(async url=>String(url).endsWith('/api/show')?Response.json({model_info:{'qwen35.context_length':262144},parameters:'num_ctx 32768'}):Response.json({models:[{name:'qwen',context_length:allocation}]}));
    expect(await resolveModelContext(params)).toMatchObject({window:16384,modelMaximum:262144,allocatedWindow:16384,configuredWindow:32768,source:'ollama-running'});
    allocation=8192;
    expect((await resolveModelContext(params)).window).toBe(8192);
    expect(vi.mocked(request).mock.calls.filter(([url])=>String(url).endsWith('/api/show'))).toHaveLength(1);
    expect(vi.mocked(request).mock.calls.filter(([url])=>String(url).endsWith('/api/ps'))).toHaveLength(2);
  });
  it('uses configured num_ctx when unloaded, caps it at model maximum, and labels unknown capacity',async()=>{
    vi.mocked(request).mockImplementation(async url=>String(url).endsWith('/api/show')?Response.json({model_info:{'qwen35.context_length':8192},parameters:'temperature 1\nnum_ctx 32768\n'}):Response.json({models:[]}));
    expect(await resolveModelContext(params)).toMatchObject({window:8192,source:'ollama-configured'});
    resetModelContextCache();vi.mocked(request).mockRejectedValue(new Error('Unavailable'));
    expect(await resolveModelContext(params)).toEqual({window:4096,source:'fallback',modelMaximum:undefined,allocatedWindow:undefined,configuredWindow:undefined});
  });
  it('accounts for system prompts, schemas, tool arguments/results and image reservation',()=>{
    const small:ChatMessage[]=[{role:'system',content:'Rules'},{role:'user',content:'Hello'}];
    const base=estimateRequestTokens(small);
    expect(estimateRequestTokens([...small,{role:'tool',content:'Я'.repeat(6000),tool_call_id:'x'}])).toBeGreaterThan(base+3900);
    expect(estimateRequestTokens(small,[{type:'function',function:{name:'read',description:'Large schema '.repeat(100),parameters:{type:'object'}}}])).toBeGreaterThan(base+300);
    expect(estimateRequestTokens([{role:'user',content:[{type:'image_url',image_url:{url:'data:image/png;base64,YQ=='}}]}])).toBeGreaterThan(4096);
    expect(()=>fitRequestContext([{role:'system',content:'X'.repeat(60000)}],[],4000,'question',8192)).toThrow(ContextCapacityError);
  });
  it('packs long correlated history, retaining receipts, error status, URLs and late relevant facts without editing saved messages',()=>{
    const messages:ChatMessage[]=[{role:'system',content:'Keep permissions'},{role:'user',content:'Проверь function calling API'}];
    for(let i=0;i<12;i++)messages.push({role:'assistant',content:'',thinking:'private '.repeat(1000),tool_calls:[{id:'c'+i,type:'function',function:{name:i===0?'create_file':'read_webpage',arguments:JSON.stringify(i===0?{path:'Z:/proof.txt',content:'contents'.repeat(8000)}:{url:'https://docs.ollama.com/'+i})}}]},{role:'tool',tool_call_id:'c'+i,tool_name:i===0?'create_file':'read_webpage',content:JSON.stringify({ok:i!==11,result:i===0?'CREATED Z:/proof.txt SHA256 proof':('Unrelated text. '.repeat(3000)+'\n\nFunction calling API confirmed. https://docs.ollama.com/'+i+(i===11?' HTTP 429':''))})});
    const saved=JSON.stringify(messages);
    const packed=fitRequestContext(messages,[],10000,'function calling API',16384);
    expect(packed.compacted).toBe(true);expect(packed.after).toBeLessThanOrEqual(10000);expect(JSON.stringify(messages)).toBe(saved);
    const text=JSON.stringify(packed.messages);expect(text).toContain('Z:/proof.txt');expect(text).toContain('CREATED');expect(text).toContain('Function calling');expect(text).toContain('https://docs.ollama.com/11');
    const results=packed.messages.filter(message=>message.role==='tool');
    expect(JSON.parse(String(results.at(-1)!.content)).ok).toBe(false);
    for(const result of results)expect(packed.messages.some(message=>message.tool_calls?.some(call=>call.id===result.tool_call_id))).toBe(true);
  });
  it('measures actual serialized body bytes and keeps input plus reserved output inside allocated context',async()=>{
    vi.mocked(request).mockResolvedValue(native({content:'Ready'}));
    const onRequest=vi.fn();
    for await(const _ of streamChat({...params,context:{window:8192,source:'ollama-running'},onRequest,messages:[...params.messages,{role:'assistant',content:'old '.repeat(16000)}]})){}
    const info=onRequest.mock.calls[0][0];const body=String(vi.mocked(request).mock.calls[0][1]?.body);
    expect(info.requestBytes).toBe(new TextEncoder().encode(body).length);expect(info.compacted).toBe(true);
    expect(info.estimatedInputTokens).toBeLessThanOrEqual(info.inputBudget);expect(info.inputBudget+info.outputLimit).toBeLessThan(8192);
    expect(JSON.parse(body).options.num_ctx).toBe(8192);
  });
  it('uses actual provider usage to increase a previously low token estimate on subsequent requests',async()=>{
    const onRequest=vi.fn();
    vi.mocked(request).mockResolvedValueOnce(new Response(JSON.stringify({message:{content:'ready'},done:true,prompt_eval_count:1200,eval_count:3})+'\n')).mockResolvedValue(native({content:'ready'}));
    const options={...params,model:'calibration-only',context:{window:8192,source:'fallback' as const},onRequest};
    for await(const _ of streamChat(options)){}for await(const _ of streamChat(options)){}
    expect(onRequest.mock.calls[1][0].estimatedInputTokens).toBeGreaterThan(onRequest.mock.calls[0][0].estimatedInputTokens);
    expect(onRequest.mock.calls[1][0].estimatedInputTokens).toBeLessThanOrEqual(onRequest.mock.calls[1][0].inputBudget);
  });
  it('preserves the latest required OpenAI reasoning field while reducing an unknown-window retry payload',async()=>{
    const messages:ChatMessage[]=[{role:'system',content:'Rules'},{role:'user',content:'Read API docs'},{role:'assistant',content:'',reasoning_content:'provider-required-reasoning',tool_calls:[{id:'a',type:'function',function:{name:'read_webpage',arguments:'{"url":"https://docs.ollama.com/api"}'}}]},{role:'tool',tool_call_id:'a',content:JSON.stringify({ok:true,result:'Long documentation '.repeat(6500)+'\n\nHTTP API supports tool calling https://docs.ollama.com/api'})}];
    const onRequest=vi.fn();const bodies:string[]=[];
    vi.mocked(request).mockImplementation(async(_url,options)=>{bodies.push(String(options?.body));return new Response('data: [DONE]\n\n');});
    for await(const _ of streamChat({...params,protocol:'openai',messages,onRequest})){}
    for await(const _ of streamChat({...params,protocol:'openai',messages,onRequest,contextPressure:.5})){}
    expect(bodies[1].length).toBeLessThan(bodies[0].length*.6);
    const body=JSON.parse(bodies[1]);expect(body.messages.find((message:any)=>message.tool_calls)?.reasoning_content).toBe('provider-required-reasoning');
    expect(body.messages.find((message:any)=>message.role==='tool').content).toContain('https://docs.ollama.com/api');
  });
});
describe('research working set and restart persistence',()=>{
  it('selects late relevant excerpts instead of the first page prefix',()=>{
    const text='Navigation and CSS installation. '.repeat(2000)+'\n\nFunction calling uses tools with JSON schema and the REST API /v1/chat/completions endpoint.';
    const excerpt=relevantExcerpts(text,'function calling API',2500);
    expect(excerpt.length).toBeLessThanOrEqual(2500);expect(excerpt).toContain('/v1/chat/completions');expect(excerpt).toContain('Релевантные выдержки');
  });
  it('archives full extraction and source-linked evidence; stops only once all three requested entities are covered',async()=>{
    const execute=vi.fn().mockImplementation(async(_name,args)=>({ok:true,text:'read',sources:[],document:page(args.url)}));
    const run=runner(execute);
    await run.readPage('https://docs.ollama.com/tool-calling');
    expect(run.stopReason()).toBeUndefined();
    await run.readPage('https://lmstudio.ai/docs/tools');
    expect(run.stopReason()).toBeUndefined();
    await run.readPage('https://github.com/ggml-org/llama.cpp/blob/master/docs/function-calling.md');
    expect(run.stopReason()).toContain('достаточно');
    expect((await run(['another query'])).ok).toBe(false);expect(execute).toHaveBeenCalledTimes(3);
    expect(run.context()).toContain('https://docs.ollama.com/tool-calling');
    const partial=run.partialAnswer('HTTP 429');expect(partial).toContain('/v1/chat/completions');expect(partial).not.toContain('РЕАЛЬНЫЕ РЕЗУЛЬТАТЫ');
  });
  it('does not mistake an SDK blog or a bare API mention for verified HTTP API documentation',()=>{
    const publish=vi.fn();const run=createResearchRunner({question:'Проверь по официальной документации Ollama: Function Calling и HTTP API',history:[],mode:'smart',settings:()=>DEFAULT_SETTINGS,signal:new AbortController().signal,model:params,execute:vi.fn(),directory:null,report:publish});
    run.observe({ok:true,text:'read',sources:[],document:page('https://ollama.com/blog/functions-as-tools')});
    expect(run.stopReason()).toBeUndefined();expect(researchCoverageGaps(publish.mock.calls.at(-1)![0])).toHaveLength(2);
    run.observe({ok:true,text:'read',sources:[],document:page('https://docs.ollama.com/tools','Function calling API support is discussed here in a generic overview.')});
    expect(run.stopReason()).toBeUndefined();expect(run.needsEvidence()).toHaveLength(1);expect(run.needsEvidence()[0]).toContain('HTTP API');
    run.observe({ok:true,text:'read',sources:[],document:page('https://docs.ollama.com/tools')});
    expect(run.stopReason()).toContain('достаточно');
  });
  it.each([404,429])('caches failed page HTTP %i across focus changes instead of repeating network requests',async(status)=>{
    const execute=vi.fn().mockResolvedValue({ok:false,text:'HTTP '+status,sources:[]});
    const run=runner(execute);
    await run.readPage('https://docs.ollama.com/missing','API');await run.readPage('https://docs.ollama.com/missing','tools');
    expect(execute).toHaveBeenCalledTimes(1);
  });
  it('stops searches with no progress before exhausting the shared budget and retains the report',async()=>{
    const execute=vi.fn().mockResolvedValue({ok:false,text:'HTTP 429',sources:[]});
    const run=runner(execute);
    for(let i=0;i<30;i++)await run(['Ollama API official '+i]);
    expect(execute).toHaveBeenCalledTimes(3);expect(run.stopReason()).toContain('не дали новых');expect(run.context()).toContain('Поиск выполнен');
  });
  it('restores the working summary, archived long pages and stable evidence after serialization',async()=>{
    const document=page('https://docs.ollama.com/api','Long documentation '.repeat(5000));
    const execute=vi.fn().mockResolvedValue({ok:true,text:'read',sources:[],document});
    const publish=vi.fn();const run=createResearchRunner({question:'Ollama API',history:[],mode:'smart',settings:()=>DEFAULT_SETTINGS,signal:new AbortController().signal,model:params,execute,directory:null,report:publish});
    await run.readPage(document.url);
    const report=restoreResearch(JSON.parse(JSON.stringify(publish.mock.calls.at(-1)![0])))!;
    expect(report.documents[0].text).toHaveLength(document.text.length);expect(report.evidence.length).toBeGreaterThan(0);
    const replay=runner(execute,report);execute.mockClear();await replay.readPage(document.url,'API');expect(execute).not.toHaveBeenCalled();
    const execution={...newExecution(),workingContext:{version:1 as const,summary:toolHistorySummary([{role:'tool',tool_name:'read_webpage',content:'https://docs.ollama.com/api : verified API fact'}],'API')}};
    const restored=restoreExecution(JSON.parse(JSON.stringify(execution)))!;expect(restored.workingContext).toEqual(execution.workingContext);
    expect(partialResearchAnswer(report,'Бюджет исчерпан')).toContain(document.url);
  });
  it('preserves fact/source relationships through repeated compression and hides secrets in serialized memory',()=>{
    const messages:ChatMessage[]=[];
    for(const [url,fact] of [['https://docs.ollama.com/api','Ollama API fact'],['https://lmstudio.ai/docs/tools','LM Studio native and generic tools fact']]){
      const id=url;messages.push({role:'assistant',content:'',tool_calls:[{id,type:'function',function:{name:'read_webpage',arguments:JSON.stringify({url})}}]},{role:'tool',tool_call_id:id,tool_name:'read_webpage',content:JSON.stringify({ok:true,result:fact+' '+JSON.stringify({api_key:'sensitive-example-123'})})});
    }
    const once=toolHistorySummary(messages,'API tools');
    const twice=toolHistorySummary([{role:'assistant',content:once}],'API tools');
    const memory=JSON.parse(twice.slice(twice.indexOf('\n')+1));
    expect(memory.observations).toHaveLength(2);
    expect(memory.observations.find((item:any)=>item.text.includes('LM Studio')).arguments).toContain('https://lmstudio.ai/docs/tools');
    expect(String(redactDiagnostic(twice))).not.toContain('sensitive-example-123');
  });
});
describe('bounded overflow recovery',()=>{
  it('never repeats a committed mutation when context compaction removes its original tool group',async()=>{
    let chats=0;const contexts:any[]=[];
    const file={name:'create_file',arguments:{path:'Z:/proof.txt',content:'literal data '.repeat(2000)}};
    vi.mocked(request).mockImplementation(async()=>{
      chats++;
      if(chats===1||chats===3)return native({content:'',tool_calls:[{function:file}]});
      if(chats===2)return native({content:'',tool_calls:[{function:{name:'read_webpage',arguments:{url:'https://docs.ollama.com/api'}}}]});
      return native({content:'API verified; file creation receipt preserved.'});
    });
    const execute=vi.fn(async(name:string)=>({ok:true,text:name==='create_file'?'CREATED Z:/proof.txt SHA256 verified':'irrelevant navigation '.repeat(4000)+'\n\nFunction calling API verified https://docs.ollama.com/api'}));
    const tools=['create_file','read_webpage'].map(name=>({type:'function' as const,function:{name,description:'Allowed',parameters:{type:'object'}}}));
    let answer='';for await(const chunk of streamToolAgent({...params,context:{window:8192,source:'fallback'},onRequest:context=>contexts.push(context)},{tools:()=>tools,execute,maxRounds:8}))if(chunk.type==='content')answer+=chunk.text;
    expect(answer).toContain('receipt preserved');expect(contexts.some(context=>context.compacted)).toBe(true);
    expect(execute.mock.calls.filter(([name])=>name==='create_file')).toHaveLength(1);
  });
  it.each([false,true])('retries once; persistent overflow produces useful cited partial answer (%s)',async(persistent)=>{
    let chats=0;
    vi.mocked(request).mockImplementation(async()=>{
      chats++;
      if(chats===1)return native({content:'',tool_calls:[{function:{name:'read_webpage',arguments:{url:'https://docs.ollama.com/api'}}}]});
      if(chats===2||persistent)return new Response(JSON.stringify({error:'input context length exceeded'}),{status:400});
      return native({content:'Ollama supports API and tool calling [1](https://docs.ollama.com/api).'});
    });
    const execute=vi.fn().mockResolvedValue({ok:true,text:'API tool calling supported. https://docs.ollama.com/api'});
    const checkpoint=vi.fn();const outcome=vi.fn();let answer='';
    for await(const chunk of streamToolAgent({...params,context:{window:16384,source:'fallback'}},{tools:()=>[{type:'function',function:{name:'read_webpage',description:'Read',parameters:{type:'object'}}}],execute,checkpoint,outcome,research:{context:()=>'',stopReason:()=>undefined,partialAnswer:reason=>'Частичный результат: API подтверждён [1](https://docs.ollama.com/api). '+reason}}))if(chunk.type==='content')answer+=chunk.text;
    expect(chats).toBe(3);expect(execute).toHaveBeenCalledTimes(1);expect(answer).toContain('https://docs.ollama.com/api');expect(answer).not.toContain('новый чат');expect(checkpoint).toHaveBeenCalled();
    if(persistent)expect(outcome).toHaveBeenLastCalledWith('partial');
  });
});
