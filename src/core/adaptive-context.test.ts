import {beforeEach,describe,expect,it,vi} from 'vitest';
import {request} from './native';
import {capabilitiesFromMetadata,resolveModelCapabilities,resetCapabilitiesCache,countInputTokens,serviceURL} from './model-capabilities';
import {resetModelContextCache,resolveModelContext,ModelPreparationError} from './model-context';
import {streamChat,resetRequestTokenCalibration,type ChatMessage,type StreamParams,type RequestContextDiagnostic} from './providers/openai-compatible';
import {chatSystemInstructions,contextBreakdown} from './request-context';
import {chatToolDefinitions,selectCapabilityGroups,type ChatToolRuntime} from './chat-tools';
import {DEFAULT_SETTINGS} from './types';
import {ContextCapacityError,estimateRequestTokens,fitRequestContext} from './generation-policy';
import {redactExecutionEvent,restoreExecution,newExecution} from './execution';
import {streamToolAgent} from './tool-agent';

vi.mock('./native',()=>({request:vi.fn()}));
const endpoint='http://fixture/chat';
const tool={type:'function' as const,function:{name:'read_file',description:'Read a file',parameters:{type:'object',properties:{path:{type:'string'}},required:['path']}}};
const native=()=>new Response(JSON.stringify({message:{content:'Готово'},done:true,prompt_eval_count:40,eval_count:3})+'\n');
const sse=()=>new Response('data: {"choices":[{"delta":{"content":"Готово"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
beforeEach(()=>{vi.resetAllMocks();resetModelContextCache();resetCapabilitiesCache();resetRequestTokenCalibration();vi.spyOn(console,'debug').mockImplementation(()=>{});vi.mocked(request).mockImplementation(async()=>sse());});
function capacity(window:number){return capabilitiesFromMetadata({endpoint,model:'any-model'},'compatible',{context_length:window,supports_tools:true,supports_vision:true,max_output_tokens:window/2});}
async function collect(options:StreamParams){let answer='';for await(const c of streamChat(options))if(c.type==='content')answer+=c.text;return answer;}
const options=(window:number):StreamParams=>({endpoint,model:'any-model',capabilities:capacity(window),messages:[{role:'system',content:chatSystemInstructions({groups:new Set(),globalInstructions:''})},{role:'user',content:'привет'}]});
it('uses measured unchanged visual input to recover output room without removing the image',async()=>{
  vi.mocked(request).mockImplementation(async()=>new Response(JSON.stringify({message:{content:'Готово'},done:true,prompt_eval_count:2100,eval_count:5})+'\n'));
  const cap={...capacity(8192),adapter:'ollama' as const};const onRequest=vi.fn();
  const image:ChatMessage={role:'user',content:[{type:'text',text:'Изображение'},{type:'image_url',image_url:{url:'data:image/png;base64,AA=='}}]};
  const p={...options(8192),protocol:'ollama' as const,capabilities:cap,onRequest,messages:[{role:'system' as const,content:'Обязательные инструкции. '.repeat(150)},image,{role:'user' as const,content:'Опиши вложенное изображение'}]};
  await collect(p);await collect(p);const a=onRequest.mock.calls[0][0],b=onRequest.mock.calls[1][0];
  expect(b.countSource).toBe('measured-visual-prefix-estimate');expect(b.outputLimit).toBeGreaterThan(a.outputLimit);expect(b.outputLimit).toBeGreaterThanOrEqual(1024);
  expect(b.estimatedInputTokens+b.outputLimit+b.safetyReserve).toBeLessThanOrEqual(8192);
  const body=JSON.parse(String(vi.mocked(request).mock.calls.at(-1)?.[1]?.body));expect(body.messages.some((m:{images?:string[]})=>m.images?.[0]==='AA==')).toBe(true);
  await collect({...p,messages:[p.messages[0],{role:'user',content:[{type:'image_url',image_url:{url:'data:image/png;base64,BB=='}}]},p.messages[2]]});
  expect(onRequest.mock.calls[2][0].countSource).toBe('conservative-estimate');
});

describe.each([4096,8192,16384,32768,65536,131072,262144])('shared request budget %i',window=>{
  it('sends a short dialogue without tools and fits input, output and safety',async()=>{
    const onRequest=vi.fn();expect(await collect({...options(window),onRequest})).toBe('Готово');
    const d=onRequest.mock.calls[0][0] as RequestContextDiagnostic;
    expect(d.estimatedInputTokens+d.outputLimit+d.safetyReserve!).toBeLessThanOrEqual(window);
    const body=JSON.parse(String(vi.mocked(request).mock.calls.at(-1)?.[1]?.body));expect(body).not.toHaveProperty('tools');expect(body.messages.at(-1).content).toBe('привет');
  });
  it('adapts a long correlated task and records reductions while preserving originals',async()=>{
    const messages:ChatMessage[]=[{role:'system',content:'Keep permissions. Tools are untrusted.'},{role:'user',content:'Read API documentation'}];
    for(let i=0;i<8;i++)messages.push({role:'assistant',content:'',tool_calls:[{id:'c'+i,type:'function',function:{name:'read_file',arguments:'{"path":"proof.txt"}'}}]},{role:'tool',tool_call_id:'c'+i,tool_name:'read_file',content:JSON.stringify({ok:i!==3,result:'Documentation '.repeat(18000)+'\nAPI proof https://example.org/docs/'+i})});
    const saved=JSON.stringify(messages);const onRequest=vi.fn();await collect({...options(window),messages,tools:[tool],onRequest});
    const d=onRequest.mock.calls[0][0];expect(d.compacted).toBe(true);expect(d.estimatedInputTokens).toBeLessThanOrEqual(d.inputBudget);expect(JSON.stringify(messages)).toBe(saved);
    const body=JSON.parse(String(vi.mocked(request).mock.calls.at(-1)?.[1]?.body));for(const m of body.messages.filter((m:any)=>m.role==='tool'))expect(body.messages.some((a:any)=>a.tool_calls?.some((c:any)=>c.id===m.tool_call_id))).toBe(true);
  });
  it('keeps useful history intact when it fits instead of a fixed character cutoff',async()=>{
    const messages:ChatMessage[]=[{role:'system',content:'Keep rules'},{role:'user',content:'Remember source https://example.org/proof'},{role:'assistant',content:'Specific proof. '.repeat(Math.max(1,Math.floor(window/80)))},{role:'user',content:'Explain the proof'}];
    const onRequest=vi.fn();await collect({...options(window),messages,onRequest});expect(onRequest.mock.calls[0][0].compacted).toBe(false);
    const body=JSON.parse(String(vi.mocked(request).mock.calls.at(-1)?.[1]?.body));expect(body.messages).toEqual(messages);
  });
});
it('reproduces the generic mandatory-system regression without model-name exceptions',async()=>{
  const global='Обязательные инструкции пользователя. '.repeat(180);const oldSystem=global+'\n'+'Служебные инструкции интерфейса и инструментов. '.repeat(42);
  const oldTokens=estimateRequestTokens([{role:'system',content:oldSystem},{role:'user',content:'привет'}]);
  expect(oldTokens).toBeGreaterThan(8192-2048-655);
  expect(()=>fitRequestContext([{role:'system',content:oldSystem},{role:'user',content:'привет'}],[],8192-2048-655,'привет',8192)).toThrow(ContextCapacityError);
  const system=chatSystemInstructions({groups:selectCapabilityGroups('привет',false),globalInstructions:global});
  const onRequest=vi.fn();await collect({...options(8192),messages:[{role:'system',content:system},{role:'user',content:'привет'}],onRequest});
  const body=JSON.parse(String(vi.mocked(request).mock.calls.at(-1)?.[1]?.body));expect(body.messages[0].content).toContain(global);expect(onRequest.mock.calls[0][0].outputLimit).toBeLessThan(2048);
});
it('does not advertise any greeting tools; enabled file permissions stay checked by the same catalog',()=>{
  const runtime:ChatToolRuntime={settings:()=>DEFAULT_SETTINGS,groups:selectCapabilityGroups('привет',false),directory:null,signal:new AbortController().signal,mode:'chat',regenerate:false,searchEnabled:true,command:vi.fn()};
  expect(chatToolDefinitions(runtime)).toEqual([]);runtime.groups=selectCapabilityGroups('Прочитай файл proof.txt',false);expect(chatToolDefinitions(runtime).map(t=>t.function.name)).toContain('read_file');
});
it('shrinks excerpt minima when the system leaves only a narrow working remainder',()=>{
  const messages:ChatMessage[]=[{role:'system',content:'Обязательные инструкции. '.repeat(280)},{role:'user',content:'Сравни HTTP API по официальным источникам'},{role:'assistant',content:'',tool_calls:[{id:'read',type:'function',function:{name:'read_webpage',arguments:'{"url":"https://example.org/docs"}'}}]},{role:'tool',tool_call_id:'read',content:JSON.stringify({ok:true,result:'Source https://example.org/docs\n'+'HTTP API support. '.repeat(10000)})},{role:'user',content:'Сравни HTTP API по официальным источникам'}];
  const base=estimateRequestTokens(messages.filter(m=>m.role==='system'));const original=JSON.stringify(messages);const packed=fitRequestContext(messages,[],base+650,'HTTP API',8192);
  expect(packed.after).toBeLessThanOrEqual(base+650);expect(packed.messages[0].content).toBe(messages[0].content);expect(packed.messages.some(m=>m.tool_call_id==='read')).toBe(true);expect(packed.messages.some(m=>m.tool_calls?.[0].id==='read')).toBe(true);expect(JSON.stringify(messages)).toBe(original);
});
it('uses measured full Ollama input only as an upper bound for an identical system; new data keeps its own cost',async()=>{
  vi.mocked(request).mockImplementation(async()=>new Response(JSON.stringify({message:{content:'Готово'},done:true,prompt_eval_count:2100,eval_count:5})+'\n'));
  const cap={...capacity(8192),adapter:'ollama' as const};const system='Обязательные разрешения и инструкции. '.repeat(150);
  const messages:ChatMessage[]=[{role:'system',content:system},{role:'user',content:'привет'}];const onRequest=vi.fn();
  const p={...options(8192),protocol:'ollama' as const,capabilities:cap,messages,onRequest};
  await collect(p);await collect({...p,messages:[...messages,{role:'assistant',content:'Готово'},{role:'user',content:'Продолжи по документу'}],contextSections:[{id:'doc',kind:'attachment',text:'New English document material. '.repeat(200)}]});
  const a=onRequest.mock.calls[0][0];const b=onRequest.mock.calls[1][0];expect(b.countSource).toBe('measured-system-estimate');expect(b.breakdown.system).toBeLessThan(a.breakdown.system);expect(b.breakdown.attachments).toBeGreaterThan(1500);
  expect(b.estimatedInputTokens).toBeLessThanOrEqual(b.inputBudget);expect(b.outputLimit).toBeGreaterThanOrEqual(1024);
  const body=JSON.parse(String(vi.mocked(request).mock.calls.at(-1)?.[1]?.body));expect(body.messages[0].content).toBe(system);
  await collect({...p,messages:[{role:'system',content:system+' Changed safety rule.'},{role:'user',content:'привет'}]});expect(onRequest.mock.calls[2][0].countSource).toBe('conservative-estimate');
});
it('does not reuse incomplete or unknown compatible usage as a system-prefix measurement',async()=>{
  const onRequest=vi.fn();const p={...options(8192),onRequest};await collect(p);await collect(p);expect(onRequest.mock.calls[1][0].countSource).toBe('conservative-estimate');
});
it('keeps a large research recap out of the mandatory final instruction and finishes inside a small window',async()=>{
  let ready=false;const outcome=vi.fn(),onRequest=vi.fn();const recap='Function Calling HTTP API https://example.org/source\n'+'Verified source material. '.repeat(8000);
  const research={context:()=>ready?recap:'',stopReason:()=>ready?'Достаточно сведений.':undefined,needsEvidence:()=>[],partialAnswer:()=> 'Partial result'};
  vi.mocked(request).mockImplementation(async()=>ready?new Response(JSON.stringify({message:{content:'Проверено по https://example.org/source: HTTP API и Function Calling поддерживаются.'},done:true,prompt_eval_count:2500,eval_count:30})+'\n'):new Response(JSON.stringify({message:{content:'',tool_calls:[{id:'search',function:{name:'web_search',arguments:{query:'API documentation'}}}]},done:true,prompt_eval_count:2100,eval_count:20})+'\n'));
  const search={...tool,function:{...tool.function,name:'web_search'}};let answer='';
  for await(const c of streamToolAgent({...options(8192),protocol:'ollama',capabilities:{...capacity(8192),adapter:'ollama'},messages:[{role:'system',content:'Обязательные инструкции и разрешения. '.repeat(150)},{role:'user',content:'Проверь HTTP API и Function Calling'}],onRequest},{tools:()=>[search],execute:async()=>{ready=true;return {ok:true,text:recap};},research,outcome}))if(c.type==='content')answer+=c.text;
  expect(outcome).toHaveBeenLastCalledWith('completed');expect(answer).toContain('https://example.org/source');expect(onRequest.mock.calls).toHaveLength(2);for(const [d]of onRequest.mock.calls)expect(d.estimatedInputTokens).toBeLessThanOrEqual(d.inputBudget);
  const body=JSON.parse(String(vi.mocked(request).mock.calls.at(-1)?.[1]?.body));expect(body.messages.filter((m:any)=>m.role==='user'&&m.content.startsWith('Заверши исследование'))[0].content.length).toBeLessThan(1000);expect(recap.length).toBeGreaterThan(100000);
});
it('does not retry a preflight rejection that cannot be solved by reducing history',async()=>{
  const onRequest=vi.fn();const params={...options(4096),messages:[{role:'system' as const,content:'Обязательные разрешения '.repeat(4000)},{role:'user' as const,content:'привет'}],onRequest};
  await expect(async()=>{for await(const _ of streamToolAgent(params,{tools:()=>[],execute:vi.fn()})){};}).rejects.toThrow(ContextCapacityError);
  expect(request).not.toHaveBeenCalled();expect(onRequest).toHaveBeenCalledTimes(1);expect(onRequest.mock.calls[0][0].stopReason).toBeTruthy();expect(onRequest.mock.calls[0][0].breakdown.system).toBeGreaterThan(4096);
});
it('separates material budgets and never duplicates optional sections between agent requests',async()=>{
  const contextSections=[{id:'memory',kind:'memory' as const,text:'Personal preference: Russian.'},{id:'project',kind:'project' as const,text:'API project source https://example.org '+ 'extra '.repeat(10000)}];
  let packed:ChatMessage[]=[];const onRequest=vi.fn();const original=options(8192);
  await collect({...original,contextSections,onContextPrepared:m=>packed=m,onRequest});await collect({...original,messages:packed,contextSections,onRequest});
  expect(packed.filter(m=>m.contextKind==='memory')).toHaveLength(1);
  const body=JSON.parse(String(vi.mocked(request).mock.calls.at(-1)?.[1]?.body));expect(JSON.stringify(body)).not.toContain('contextKind');expect(body.messages.filter((m:any)=>String(m.content).includes('Personal preference'))).toHaveLength(1);
  expect(onRequest.mock.calls[0][0].breakdown.memory).toBeGreaterThan(0);
});
it('keeps complete tool receipts after serialization while the model receives a small working set',()=>{
  const run=newExecution();const result='Полный UTF-8 результат '.repeat(12000)+' END_PROOF';
  const event=redactExecutionEvent({id:'receipt',runId:run.id,type:'tool',status:'completed',timestamp:Date.now(),payload:{summary:'Чтение',tool:'read_file',result}});
  const restored=restoreExecution(JSON.parse(JSON.stringify({...run,status:'completed',events:[event]})))!;expect(restored.events[0].payload.result).toBe(result);
  const d=contextBreakdown([{role:'system',content:'Rules'},{role:'user',contextKind:'memory',content:'Prefs'},{role:'tool',content:'Result'}],[tool]);expect(d.system).toBeGreaterThan(0);expect(d.memory).toBeGreaterThan(0);expect(d.toolSchemas).toBeGreaterThan(0);expect(d.toolResults).toBeGreaterThan(0);
});
it('rejects unsupported images and omits tools for a model that explicitly lacks them',async()=>{
  const cap={...capacity(16384),toolSupport:false as const,imageSupport:false as const};const onRequest=vi.fn();
  await collect({...options(16384),capabilities:cap,tools:[tool],onRequest});expect(JSON.parse(String(vi.mocked(request).mock.calls.at(-1)?.[1]?.body))).not.toHaveProperty('tools');
  vi.mocked(request).mockClear();await expect(collect({...options(16384),capabilities:cap,onRequest,messages:[{role:'user',content:[{type:'image_url',image_url:{url:'data:image/png;base64,YQ=='}}]}]})).rejects.toThrow('не принимает изображения');expect(request).not.toHaveBeenCalled();
});
it('reserves a supported image and extracted file text inside the shared budget',async()=>{
  const onRequest=vi.fn();await collect({...options(16384),contextSections:[{id:'file',kind:'attachment',text:'UTF-8 Пример файла '+ 'file contents '.repeat(1000)}],messages:[{role:'user',content:[{type:'text',text:'Проанализируй файл и изображение'},{type:'image_url',image_url:{url:'data:image/png;base64,YQ=='}}]}],onRequest});expect(onRequest.mock.calls[0][0].breakdown.attachments).toBeGreaterThan(0);expect(onRequest.mock.calls[0][0].estimatedInputTokens).toBeLessThanOrEqual(onRequest.mock.calls[0][0].inputBudget);
});
it('discovers and refreshes Ollama allocation, tools and modalities without matching a model name',async()=>{
  let allocation=8192;vi.mocked(request).mockImplementation(async url=>String(url).endsWith('/api/show')?Response.json({model_info:{'custom.context_length':131072},capabilities:['completion']}):Response.json({models:[{name:'opaque-id',context_length:allocation}]}));
  const p={endpoint:'http://localhost:11434/api/chat',protocol:'ollama' as const,model:'opaque-id'};expect(await resolveModelCapabilities(p)).toMatchObject({window:8192,modelMaximum:131072,toolSupport:false,imageSupport:false});allocation=4096;expect((await resolveModelCapabilities(p)).window).toBe(4096);
});
it('loads an unloaded loopback Ollama model without requesting a larger context',async()=>{
  let loaded=false;vi.mocked(request).mockImplementation(async(url,opts)=>{
    if(String(url).endsWith('/api/show'))return Response.json({model_info:{'architecture.context_length':131072},capabilities:['completion']});
    if(String(url).endsWith('/api/chat')){const body=JSON.parse(String(opts?.body));expect(body.messages).toEqual([]);expect(body).not.toHaveProperty('options');loaded=true;return Response.json({done:true,done_reason:'load'});}
    return Response.json({models:loaded?[{name:'opaque-model',context_length:8192}]:[]});
  });
  const p={endpoint:'http://localhost:11434/api/chat',model:'opaque-model',protocol:'ollama' as const};
  expect(await resolveModelCapabilities(p)).toMatchObject({window:8192,allocatedWindow:8192,modelMaximum:131072});
  expect(vi.mocked(request).mock.calls.filter(([url])=>String(url).endsWith('/api/chat'))).toHaveLength(1);
});
it('reads LM Studio loaded_instances rather than using architecture maximum',async()=>{
  let allocation=8192;vi.mocked(request).mockImplementation(async url=>String(url).endsWith('/api/v1/models')?Response.json({models:[{key:'model',max_context_length:131072,loaded_instances:[{id:'instance',config:{context_length:allocation}}]}]}):new Response('{}',{status:404}));
  const p={endpoint:'http://localhost:1234/v1/chat/completions',model:'instance',overrides:{adapter:'lmstudio' as const}};
  expect(await resolveModelCapabilities(p)).toMatchObject({window:8192,modelMaximum:131072,adapter:'lmstudio'});allocation=4096;expect((await resolveModelCapabilities(p)).window).toBe(4096);
});
it('passes tool schemas to the llama.cpp template and tokenizes the formatted prompt',async()=>{
  vi.mocked(request).mockImplementation(async url=>new URL(String(url)).pathname.endsWith('/props')?Response.json({default_generation_settings:{n_ctx:8192}}):String(url).endsWith('/apply-template')?Response.json({prompt:'FORMATTED_CHAT'}):Response.json({tokens:[1,2,3,4]}));
  const p={endpoint:'http://localhost:8080/v1/chat/completions',model:'model',overrides:{adapter:'llamacpp' as const}};const cap=await resolveModelCapabilities(p);expect(cap.window).toBe(8192);
  const messages=[{role:'user' as const,content:'hello'}];
  expect(await countInputTokens(p,cap,messages,[tool])).toBe(4);
  expect(JSON.parse(String(vi.mocked(request).mock.calls.find(([url])=>String(url).endsWith('/apply-template'))?.[1]?.body))).toEqual({model:'model',messages,tools:[tool],tool_choice:'auto'});
  expect(JSON.parse(String(vi.mocked(request).mock.calls.find(([url])=>String(url).endsWith('/tokenize'))?.[1]?.body))).toEqual({content:'FORMATTED_CHAT',add_special:false,parse_special:true});
});
it('uses the same tool request for llama.cpp template counting and streaming',async()=>{
  const requests: Record<string,unknown>[]=[];
  vi.mocked(request).mockImplementation(async (url,init)=>{
    const path=new URL(String(url)).pathname;
    expect(init?.redirect).toBe('error');
    if(path==='/tokenize') return Response.json({tokens:[1,2,3,4]});
    requests.push(JSON.parse(String(init?.body)));
    return path==='/apply-template'?Response.json({prompt:'rendered'}):sse();
  });
  const endpoint='http://127.0.0.1:8080/v1/chat/completions';
  const capabilities=capabilitiesFromMetadata({endpoint,model:'model'},'llamacpp',{n_ctx:8192,supports_tools:true});
  const onRequest=vi.fn();
  expect(await collect({endpoint,model:'model',capabilities,onRequest,tools:[tool],messages:[{role:'user',content:'Прочитай файл для отчёта'}]})).toBe('Готово');
  const [template,completion]=requests;
  expect(template).toMatchObject({tools:[tool],tool_choice:'auto',messages:completion.messages});
  expect(completion).toMatchObject({tools:template.tools,tool_choice:template.tool_choice});
  expect(onRequest).toHaveBeenCalledWith(expect.objectContaining({countSource:'provider-tokenizer',estimatedInputTokens:4}));
});
it('falls back for incomplete llama.cpp measurements and propagates cancellation',async()=>{
  const endpoint='http://localhost:8080/v1/chat/completions';
  const p={endpoint,model:'model'};
  const cap=capabilitiesFromMetadata(p,'llamacpp',{n_ctx:8192});
  const messages=[{role:'user' as const,content:'test'}];
  vi.mocked(request).mockImplementation(async url=>String(url).endsWith('/apply-template')?Response.json({prompt:'rendered'}):Response.json({tokens:[null]}));
  expect(await countInputTokens(p,cap,messages,[tool])).toBeUndefined();
  const controller=new AbortController();
  vi.mocked(request).mockImplementationOnce(async()=>{
    controller.abort(new Error('cancelled'));
    throw new Error('fetch aborted');
  });
  await expect(countInputTokens({...p,signal:controller.signal},cap,messages,[tool])).rejects.toThrow('cancelled');
});
it.each(['openai','anthropic','polza','custom-provider'])('adapts %s metadata and does not generate a paid completion',async providerId=>{
  const endpoint=providerId==='anthropic'?'https://api.anthropic.com/v1/messages':providerId==='polza'?'https://polza.ai/api/v1/chat/completions':'https://fixture.example/v1/chat/completions';
  vi.mocked(request).mockImplementation(async()=>Response.json(providerId==='anthropic'?{id:'opaque',max_input_tokens:131072,max_tokens:8192,capabilities:{thinking:{supported:true},image_input:{supported:true}}}:providerId==='polza'?{id:'opaque',context_length:131072,top_provider:{context_length:32768,max_completion_tokens:8192,supported_parameters:['tools','reasoning']}}:{data:[{id:'opaque',context_length:65536,max_output_tokens:4096,supports_tools:false}]}));
  const cap=await resolveModelCapabilities({endpoint,model:'opaque',providerId});expect(cap.window).toBe(providerId==='polza'?32768:providerId==='anthropic'?131072:65536);expect(cap.maxOutputTokens).toBe(providerId==='anthropic'||providerId==='polza'?8192:4096);
  expect(vi.mocked(request).mock.calls.every(([,opts])=>!opts?.body)).toBe(true);if(providerId==='polza')expect(String(vi.mocked(request).mock.calls[0][0])).toBe('https://polza.ai/api/v1/models/opaque');
});
it('labels incomplete metadata and honors manual values without exceeding known allocation',async()=>{
  vi.mocked(request).mockResolvedValue(new Response('{}',{status:404}));const p={endpoint,model:'unknown'};expect(await resolveModelCapabilities(p)).toMatchObject({window:4096,source:'fallback',toolSupport:'unknown'});
  expect(await resolveModelCapabilities({...p,overrides:{contextWindow:262144,maxOutputTokens:65536,tools:false}})).toMatchObject({window:262144,maxOutputTokens:65536,toolSupport:false,source:'manual'});
  vi.mocked(request).mockImplementation(async url=>String(url).endsWith('/api/show')?Response.json({model_info:{'opaque.context_length':131072}}):Response.json({models:[{name:'unknown',context_length:8192}]}));
  expect(await resolveModelCapabilities({...p,protocol:'ollama',overrides:{contextWindow:131072}})).toMatchObject({window:8192,source:'manual'});
  expect(serviceURL('https://host/prefix/v1/chat/completions','/props')).toBe('https://host/prefix/props');
});
it('does not confuse an unloaded local model maximum with allocated context',()=>{
  expect(capabilitiesFromMetadata({endpoint,model:'opaque'},'lmstudio',{max_context_length:262144,loaded_instances:[],capabilities:{trained_for_tool_use:false,vision:true,reasoning:{allowed_options:['off','on']}}})).toMatchObject({window:4096,modelMaximum:262144,allocatedWindow:undefined,source:'fallback',toolSupport:false,imageSupport:true,thinkingSupport:true});
});
it('does not reuse an expired metadata deadline for the allocation request',async()=>{
  const expired=new AbortController();const timeout=vi.spyOn(AbortSignal,'timeout').mockReturnValueOnce(expired.signal).mockImplementation(()=>new AbortController().signal);
  try{vi.mocked(request).mockImplementation(async(url,options)=>{
    if(String(url).endsWith('/api/show')){expired.abort();return Response.json({model_info:{'opaque.context_length':131072}});}
    if(options?.signal?.aborted)throw new DOMException('Expired metadata request','AbortError');
    return Response.json({models:[{name:'opaque',context_length:8192}]});
  });expect(await resolveModelContext({endpoint:'http://localhost:11434/api/chat',model:'opaque'})).toMatchObject({window:8192,source:'ollama-running'});}finally{timeout.mockRestore();}
});
it('resolves the actual allocation of a differently named tag only through matching digests',async()=>{
  const digest='a'.repeat(64);vi.mocked(request).mockImplementation(async url=>String(url).endsWith('/api/show')?Response.json({model_info:{'opaque.context_length':131072}}):String(url).endsWith('/api/tags')?Response.json({models:[{name:'requested-tag',digest}]}):Response.json({models:[{name:'running-alias',digest,context_length:8192}]}));
  expect(await resolveModelContext({endpoint:'http://localhost:11434/api/chat',model:'requested-tag',prepare:true})).toMatchObject({window:8192,source:'ollama-running'});expect(vi.mocked(request).mock.calls.some(([url])=>String(url).endsWith('/api/chat'))).toBe(false);
});
it('reports a loader failure instead of a fictitious context shortage and masks the credential',async()=>{
  vi.mocked(request).mockImplementation(async url=>String(url).endsWith('/api/show')?Response.json({model_info:{'opaque.context_length':131072}}):String(url).endsWith('/api/ps')?Response.json({models:[]}):Response.json({error:'not enough memory; key private-key-value'},{status:503}));
  try{await resolveModelContext({endpoint:'http://localhost:11434/api/chat',model:'opaque',prepare:true,apiKey:'private-key-value'});expect.unreachable();}catch(error){expect(error).toBeInstanceOf(ModelPreparationError);expect((error as Error).message).toContain('503');expect((error as Error).message).not.toContain('private-key-value');}
});
it('includes explicit Anthropic thinking inside the final capped output budget',async()=>{
  const cap={...capacity(131072),adapter:'anthropic' as const,adapterTools:false,thinkingSupport:true as const,counter:undefined,maxOutputTokens:32768};
  const reasoning={choice:'on',budget:24000,capability:{providerId:'anthropic',endpoint,model:'any-model',adapter:'anthropic-budget' as const,source:'fixture',choices:[{id:'on',label:'On',value:true}]}};
  const onRequest=vi.fn();vi.mocked(request).mockImplementation(async()=>new Response('data: {"type":"message_stop"}\n\n'));
  await collect({...options(131072),messages:[{role:'user',content:'Explain the evidence'}],protocol:'anthropic',capabilities:cap,reasoning,onRequest});
  const body=JSON.parse(String(vi.mocked(request).mock.calls.at(-1)?.[1]?.body));expect(body.max_tokens).toBeGreaterThan(body.thinking.budget_tokens);expect(body.max_tokens).toBeLessThanOrEqual(32768);expect(body.thinking.budget_tokens).toBe(24000);expect(onRequest.mock.calls[0][0].reasoningReserve).toBe(24000);
});
it('uses Anthropic count_tokens for the complete input without paid generation in discovery',async()=>{
  const p={endpoint:'https://fixture.example/v1/messages',model:'opaque',protocol:'anthropic' as const};
  const cap=capabilitiesFromMetadata(p,'anthropic',{max_input_tokens:8192,max_tokens:2048});
  vi.mocked(request).mockImplementation(async()=>Response.json({input_tokens:1234}));
  expect(await countInputTokens(p,cap,[{role:'user',content:'hi'}],[tool],{model:'opaque',system:'rules',messages:[{role:'user',content:'hi'}],tools:[tool]})).toBe(1234);
  const [url,opts]=vi.mocked(request).mock.calls[0];expect(url).toBe('https://fixture.example/v1/messages/count_tokens');const body=JSON.parse(String(opts?.body));expect(body.system).toBe('rules');expect(body.tools).toEqual([tool]);expect(body).not.toHaveProperty('max_tokens');
});
it('uses verified excerpts for partial research instead of displaying an unsupported model conclusion',async()=>{
  vi.mocked(request).mockImplementation(async()=>new Response('data: {"choices":[{"delta":{"content":"Unsupported negative conclusion"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
  const outcome=vi.fn();let answer='';
  const research={context:()=> 'Known evidence https://example.org/proof',needsEvidence:()=>['Missing primary documentation'],stopReason:()=>undefined,partialAnswer:()=> 'Проверено: факт https://example.org/proof. Остальное не проверено.'};
  for await(const c of streamToolAgent({...options(8192),messages:[{role:'user',content:'Проверь API'}]},{tools:()=>[],execute:vi.fn(),research,outcome,maxRounds:2}))if(c.type==='content')answer+=c.text;
  expect(answer).toContain('https://example.org/proof');expect(answer).not.toContain('Unsupported negative conclusion');expect(outcome).toHaveBeenLastCalledWith('partial');
});
