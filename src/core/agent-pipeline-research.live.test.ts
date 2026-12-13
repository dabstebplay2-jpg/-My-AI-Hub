import {readPrivateFixture} from './fixtures/private-live-input';
import {expect,it,vi} from 'vitest';
import {writeFileSync} from 'node:fs';
import {analyzeIntent} from './intent';
import {composeResponseSystem,responsePolicy} from './response-policy';
import {resolveModelCapabilities} from './model-capabilities';
import {streamToolAgent} from './tool-agent';
import type {StreamParams,RequestContextDiagnostic} from './providers/openai-compatible';
import {createResearchRunner} from './research/session';
import {restoreResearch} from './research/restore';
import {indexEvidence,evidencePacket,auditGrounding} from './research/evidence';
import {dateInRange} from './time-context';
import {executeTool} from './tools';
import {DEFAULT_SETTINGS} from './types';
import type {ResearchReport} from './research/types';
vi.mock('./native',async original=>({...await original<object>(),request:(url:string,options:RequestInit)=>fetch(url,options)}));
// The CLI harness uses real public HTTP reads. Desktop UI checks separately
// exercise the existing Rust network boundary; this never modifies that boundary.
vi.mock('./research/public-network',async original=>{
  const api=await original<typeof import('./research/public-network')>();
  return {...api,fetchPublic:async(url:string,_kind:string,signal:AbortSignal)=>{
    if(!api.publicUrl(url))throw new Error('Public URL required');
    const response=await fetch(url,{signal});if(!response.ok)throw new Error('HTTP '+response.status);
    if(!api.publicUrl(response.url))throw new Error('Public redirect required');
    return {url:response.url,mime:response.headers.get('content-type')||'text/html',bytes:new Uint8Array(await response.arrayBuffer())};
  }};
});
const live=!!process.env.DABSTEB_PIPELINE_RESEARCH_LIVE;
async function params():Promise<Omit<StreamParams,'messages'>>{
  const p={endpoint:'http://localhost:11434/api/chat',model:'qwen3.5:9b-q4_K_M',providerId:'ollama',protocol:'ollama' as const,signal:AbortSignal.timeout(240000),temperature:0};
  const cap=await resolveModelCapabilities(p);return {...p,reasoning:cap.thinkingSupport===true?{capability:{endpoint:p.endpoint,providerId:p.providerId,model:p.model,adapter:'ollama' as const,choices:[{id:'off',label:'Off',value:false}],source:'provider metadata'},choice:'off'}:undefined};
}
it.skipIf(!live)('real news retrieval keeps its topic and tightens the period on a fresh follow-up',async()=>{
  const p=await params();const history:{role:'user'|'assistant';content:string}[]=[];let task=analyzeIntent('Найди новости ИИ за эту неделю');
  for(const [index,question] of ['Найди новости ИИ за эту неделю','Нет, поищи более свежие'].entries()){
    if(index)task=analyzeIntent(question,history,task);let report:ResearchReport|undefined;
    const runner=createResearchRunner({question:task.question,task,history,mode:'smart',settings:()=>DEFAULT_SETTINGS,signal:p.signal!,model:p,execute:executeTool,directory:null,report:r=>{report=r;}});
    await runner([task.searchTopic]);const requests:RequestContextDiagnostic[]=[];let answer='',status='';
    for await(const c of streamToolAgent({...p,responsePlan:responsePolicy(task),onRequest:d=>requests.push(d),messages:[{role:'system',content:composeResponseSystem(task,responsePolicy(task),{globalInstructions:'',initialReaction:true})},...history,{role:'user',content:question}]},{tools:()=>[],execute:async()=>{throw new Error('No extra model tools in this validation');},research:runner,outcome:s=>{status=s;},maxRounds:3}))if(c.type==='content')answer+=c.text;
    writeFileSync(`artifacts/agent-pipeline-live-news-${index}.json`,JSON.stringify({question,task,status,answer,report,requests,nativeBoundary:false},null,2));
    expect(report).toBeDefined();expect(report!.plan.queries.join(' ')).toMatch(/intelligence|ИИ/iu);expect(report!.plan.queries.join(' ')).not.toMatch(/привет|поищи более свежие/iu);
    expect(report!.plan.timeRange?.kind).toBe(index?'rolling':'calendar-week');
    for(const source of report!.sources.filter(s=>s.readStatus==='read'&&!s.collection))expect(source.publishedAt&&dateInRange(source.publishedAt,task.time!)).toBeTruthy();
    expect(answer.length).toBeGreaterThan(100);expect(answer).not.toMatch(/телефонн.{0,20}номер/iu);history.push({role:'user',content:question},{role:'assistant',content:answer});
  }
},550000);
it.skipIf(!live)('real Qwen regenerates a guide from the saved native-read sources with the current excerpt selector',async()=>{
  const workspace=JSON.parse(readPrivateFixture('agent-pipeline-ui-profile/workspace.json'));
  const chat=Object.values(workspace.chats).find((c:any)=>Object.values(c.research||{}).some((r:any)=>r.plan.kind==='guide')) as any;
  const raw=Object.values(chat.research).find((r:any)=>r.plan.kind==='guide');let report=indexEvidence(restoreResearch(raw)!);
  const question='Привет, помоги собрать Касторию в HSR. Нужен практический гайд: характеристики, реликвии, световые конусы, команды и ротация. Проверь актуальные рекомендации и приведи источники.';
  const task=analyzeIntent(question),p=await params();report=indexEvidence({...report,plan:{...report.plan,task}});const policy=responsePolicy(task);
  const runner=createResearchRunner({question,task,history:[],mode:'smart',settings:()=>DEFAULT_SETTINGS,signal:p.signal!,model:p,execute:executeTool,directory:null,prepared:report,report:r=>{report=r;}});
  let answer='',status='';const requests:RequestContextDiagnostic[]=[];
  for await(const c of streamToolAgent({...p,responsePlan:policy,onRequest:d=>requests.push(d),messages:[{role:'system',content:composeResponseSystem(task,policy,{globalInstructions:'',initialReaction:true})},{role:'user',content:question}]},{tools:()=>[],execute:async()=>{throw new Error('Archived source check');},research:runner,outcome:s=>{status=s;},maxRounds:3}))if(c.type==='content')answer+=c.text;
  writeFileSync('artifacts/agent-pipeline-live-guide-final.json',JSON.stringify({model:p.model,answer,status,report,packet:evidencePacket(report,6500),requests,issues:auditGrounding(answer,report)},null,2));
  expect(answer.length).toBeGreaterThan(600);expect(answer).toMatch(/Кастори|Castorice/);expect(answer).toContain('https://');expect(report.plan.task?.aspects).toContain('Световые конусы');expect(auditGrounding(answer,report)).toEqual([]);
},300000);
it.skipIf(!live)('real Qwen verifies the native-read official comparison without invented support versions',async()=>{
  const saved=JSON.parse(readPrivateFixture('agent-pipeline-ui-comparison.json'));
  const question='Подробно сравни Ollama, LM Studio и llama.cpp по поддержке HTTP API и Function Calling. Проверь по официальной документации, укажи условия поддержки и ссылки.';
  const task=analyzeIntent(question),p=await params(),policy=responsePolicy(task);let report=indexEvidence(restoreResearch(saved.research)!);
  const runner=createResearchRunner({question,task,history:[],mode:'smart',settings:()=>DEFAULT_SETTINGS,signal:p.signal!,model:p,execute:executeTool,directory:null,prepared:report,report:r=>{report=r;}});
  let answer='',status='';const requests:RequestContextDiagnostic[]=[];
  for await(const c of streamToolAgent({...p,responsePlan:policy,onRequest:d=>requests.push(d),messages:[{role:'system',content:composeResponseSystem(task,policy,{globalInstructions:'',initialReaction:true})},{role:'user',content:question}]},{tools:()=>[],execute:async()=>{throw new Error('Saved official source check');},research:runner,outcome:s=>{status=s;},maxRounds:4}))if(c.type==='content')answer+=c.text;
  const issues=auditGrounding(answer,report);writeFileSync('artifacts/agent-pipeline-live-comparison-final.json',JSON.stringify({model:p.model,answer,status,report,requests,issues},null,2));
  expect(issues).toEqual([]);expect(answer.length).toBeGreaterThan(600);for(const name of ['Ollama','LM Studio','llama.cpp'])expect(answer).toContain(name);expect(answer).toContain('https://');expect(answer).not.toContain('0.1.32');expect(report.claims?.find(c=>c.subject==='llama.cpp'&&c.aspect==='HTTP API')?.statement).toMatch(/chat completions|HTTP server|\/v1\/chat\/completions/iu);
},300000);
