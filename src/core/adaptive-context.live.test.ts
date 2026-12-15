import { syntheticComparisonReport } from './fixtures/research-replay';
import { expect,it,vi } from 'vitest';
import { mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import { syntheticFullInstructions,syntheticLegacySystem } from './fixtures/adaptive-instructions';
import { streamToolAgent } from './tool-agent';
import { chatSystemInstructions } from './request-context';
import { selectCapabilityGroups,chatToolDefinitions,executeChatTool,type ChatToolRuntime } from './chat-tools';
import { DEFAULT_SETTINGS } from './types';
import { estimateRequestTokens,fitRequestContext } from './generation-policy';
import { resolveModelCapabilities } from './model-capabilities';
import { type ChatMessage,type RequestContextDiagnostic } from './providers/openai-compatible';
vi.mock('./native',async original=>({...await original<object>(),request:(url:string,options:RequestInit)=>fetch(url,options)}));

it.skipIf(!process.env.DABSTEB_ADAPTIVE_LIVE)('real installed LFM at 8192 answers hello with complete unchanged instructions',async()=>{
  const model='lfm2.5:24b';const endpoint='http://localhost:11434/api/chat';
  const instructions=process.env.DABSTEB_INSTRUCTIONS_FIXTURE
    ? JSON.parse(readFileSync(process.env.DABSTEB_INSTRUCTIONS_FIXTURE,'utf8')).instructions as string
    : syntheticFullInstructions;
  const legacy=syntheticLegacySystem;
  const legacyMessages:ChatMessage[]=[{role:'system',content:legacy+'\n\n'+instructions},{role:'user',content:'привет'}];
  expect(()=>fitRequestContext(legacyMessages,[],8192-2048-655,'привет',8192)).toThrow('Обязательная часть');
  const params={endpoint,providerId:'ollama',protocol:'ollama' as const,model,signal:AbortSignal.timeout(240000)};
  const psBefore=await (await fetch('http://localhost:11434/api/ps')).json();
  const initiallyLoaded=psBefore.models.some((m:any)=>m.name===model);
  const automatic=await resolveModelCapabilities(params);
  expect(automatic.allocatedWindow).toBeGreaterThan(0);
  // Allocate the test window without changing
  // the Modelfile, server defaults, application settings or user workspace.
  const warm=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model,messages:[],stream:false,options:{num_ctx:8192,num_predict:1}}),signal:AbortSignal.timeout(240000)});expect(warm.ok).toBe(true);
  const cap=await resolveModelCapabilities(params);expect(cap.allocatedWindow).toBe(8192);expect(cap.modelMaximum).toBeGreaterThanOrEqual(8192);
  const requests:RequestContextDiagnostic[]=[];const usage:unknown[]=[];let answer='';const execute=vi.fn();
  const system=chatSystemInstructions({groups:selectCapabilityGroups('привет',false),globalInstructions:instructions});
  for await(const chunk of streamToolAgent({...params,messages:[{role:'system',content:system},{role:'user',content:'привет'}],onRequest:d=>requests.push(d),onUsage:d=>usage.push(d)},{tools:()=>[],execute,maxRounds:2}))if(chunk.type==='content')answer+=chunk.text;
  const proof={model,initiallyLoaded,automaticWindow:automatic.allocatedWindow,automaticSource:automatic.source,window:cap.window,maximum:cap.modelMaximum,instructionCharacters:instructions.length,instructionBytes:Buffer.byteLength(instructions),instructionsUnchanged:system.includes(instructions),legacyInputEstimate:estimateRequestTokens(legacyMessages),legacyInputBudget:8192-2048-655,answer,requests,usage,toolCalls:execute.mock.calls.length};
  mkdirSync('artifacts',{recursive:true});
  writeFileSync('artifacts/adaptive-live-lfm.json',JSON.stringify(proof,null,2));
  expect(answer.trim().length).toBeGreaterThan(5);expect(answer).toMatch(/привет|здравств|помочь|помощ/iu);expect(requests).toHaveLength(1);expect(requests[0].allocatedWindow).toBe(8192);expect(requests[0].requestedWindow).toBe(8192);expect(requests[0].estimatedInputTokens+requests[0].outputLimit+requests[0].safetyReserve!).toBeLessThanOrEqual(8192);expect(execute).not.toHaveBeenCalled();
},500000);

it.skipIf(!process.env.DABSTEB_ADAPTIVE_LIVE)('real LFM uses a registered calculator and finalizes with full instructions at 8192',async()=>{
  const model='lfm2.5:24b';const endpoint='http://localhost:11434/api/chat';const signal=AbortSignal.timeout(240000);
  const instructions=process.env.DABSTEB_INSTRUCTIONS_FIXTURE
    ? JSON.parse(readFileSync(process.env.DABSTEB_INSTRUCTIONS_FIXTURE,'utf8')).instructions as string
    : syntheticFullInstructions;
  const task='Обязательно вызови инструмент calculate для проверки выражения 65000-24000-12000-5000-4000. Затем кратко сообщи остаток бюджета.';
  const groups=selectCapabilityGroups(task,false);const calls:{name:string;args:unknown}[]=[];const requests:RequestContextDiagnostic[]=[];
  const runtime:ChatToolRuntime={settings:()=>DEFAULT_SETTINGS,directory:null,signal,mode:'chat',regenerate:false,searchEnabled:false,groups,command:async()=>{throw new Error('Not allowed in this test');}};
  let answer='';let status='';
  for await(const c of streamToolAgent({endpoint,model,providerId:'ollama',protocol:'ollama',signal,messages:[{role:'system',content:chatSystemInstructions({groups,globalInstructions:instructions})},{role:'user',content:task}],onRequest:d=>requests.push(d)},{tools:()=>chatToolDefinitions(runtime),execute:async(name,args)=>{calls.push({name,args});return executeChatTool(name,args,runtime);},outcome:s=>{status=s;},maxRounds:4}))if(c.type==='content')answer+=c.text;
  mkdirSync('artifacts',{recursive:true});
  writeFileSync('artifacts/adaptive-live-lfm-tool.json',JSON.stringify({model,status,answer,calls,requests},null,2));
  expect(calls.some(c=>c.name==='calculate')).toBe(true);expect(answer.replace(/\s/g,'')).toContain('20000');expect(status).toBe('completed');for(const d of requests)expect(d.estimatedInputTokens).toBeLessThanOrEqual(d.inputBudget!);
},300000);

it.skipIf(!process.env.DABSTEB_ADAPTIVE_LIVE)('real Qwen adapts archived synthetic long pages to 8192 and retains cited findings',async()=>{
  const saved=syntheticComparisonReport(true);const model='qwen3.5:9b-q4_K_M';const endpoint='http://localhost:11434/api/chat';
  const warm=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model,messages:[],stream:false,options:{num_ctx:8192,num_predict:1}}),signal:AbortSignal.timeout(240000)});expect(warm.ok).toBe(true);
  const question='По уже прочитанным учебным отрывкам кратко сравни Function Calling и HTTP API у Ollama, LM Studio и llama.cpp. Дай ссылки на каждый продукт. Не ищи больше.';
  const instructions=process.env.DABSTEB_INSTRUCTIONS_FIXTURE?String(JSON.parse(readFileSync(process.env.DABSTEB_INSTRUCTIONS_FIXTURE,'utf8')).instructions):'';
  const messages:ChatMessage[]=[{role:'system',content:chatSystemInstructions({groups:new Set(),globalInstructions:instructions})},{role:'user',content:question}];
  for(let i=0;i<3;i++)for(const [j,d] of saved.documents.filter(d=>d.status==='read').entries())messages.push({role:'assistant',content:'',tool_calls:[{id:'r'+i+'_'+j,type:'function',function:{name:'read_webpage',arguments:JSON.stringify({url:d.url})}}]},{role:'tool',tool_call_id:'r'+i+'_'+j,tool_name:'read_webpage',content:JSON.stringify({ok:true,result:'Source '+d.url+'\n'+d.text})});
  messages.push({role:'user',content:question});const requests:RequestContextDiagnostic[]=[];const usage:unknown[]=[];let answer='';
  let status='';
  for await(const c of streamToolAgent({endpoint,providerId:'ollama',protocol:'ollama',model,messages,signal:AbortSignal.timeout(240000),onRequest:d=>requests.push(d),onUsage:d=>usage.push(d),temperature:0},{tools:()=>[],execute:async()=>{throw new Error('Archived sources must not be fetched again');},outcome:value=>{status=value;}}))if(c.type==='content')answer+=c.text;
  writeFileSync('artifacts/adaptive-live-qwen'+(instructions?'-full':'')+'.json',JSON.stringify({model,status,instructionCharacters:instructions.length,answer,originalEstimate:estimateRequestTokens(messages),originalCharacters:JSON.stringify(messages).length,requests,usage},null,2));
  expect(status).toBe('completed');
  expect(answer.length).toBeGreaterThan(350);expect(answer).toMatch(/Ollama/);expect(answer).toMatch(/LM\s*Studio/iu);expect(answer).toContain('llama.cpp');expect(answer).toContain('https://');expect(requests[0].compacted).toBe(true);expect(requests[0].requestedWindow).toBe(8192);expect(requests[0].estimatedInputTokens).toBeLessThanOrEqual(requests[0].inputBudget!);
},500000);

it('provides an archive long enough to exercise context fitting without a real research dump', () => {
  const report = syntheticComparisonReport(true);
  const messages: ChatMessage[] = report.documents.flatMap(doc => [
    {role:'user', content:report.plan.question},
    {role:'assistant', content:doc.text},
  ]);
  expect(report.sources.every(source=>new URL(source.url).hostname.endsWith('.fixture.example'))).toBe(true);
  expect(estimateRequestTokens([...messages,...messages,...messages])).toBeGreaterThan(8192-2048-655);
});
