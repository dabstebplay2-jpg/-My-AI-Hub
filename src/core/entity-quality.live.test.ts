import {readPrivateFixture} from './fixtures/private-live-input';
import {it,expect,vi} from 'vitest';
import {writeFileSync} from 'node:fs';
import {analyzeIntent,type TaskIntent} from './intent';
import {containsName,matchTarget} from './entity-target';
import {createResearchRunner} from './research/session';
import {subjectCells} from './research/subject-answer';
import {resolveModelCapabilities} from './model-capabilities';
import {executeTool} from './tools';
import {DEFAULT_SETTINGS} from './types';
import {restoreResearch} from './research/restore';
import type {ResearchReport} from './research/types';
import type {StreamParams,RequestContextDiagnostic} from './providers/openai-compatible';
vi.mock('./native',async original=>({...await original<object>(),request:(url:string,options:RequestInit)=>fetch(url,options)}));
vi.mock('./research/public-network',async original=>{const api=await original<typeof import('./research/public-network')>();return {...api,fetchPublic:async(url:string,_kind:string,signal:AbortSignal)=>{if(!api.publicUrl(url))throw new Error('Public URL required');const r=await fetch(url,{signal});if(!r.ok)throw new Error('HTTP '+r.status);if(!api.publicUrl(r.url))throw new Error('Public redirect required');return {url:r.url,mime:r.headers.get('content-type')||'text/html',bytes:new Uint8Array(await r.arrayBuffer())};}};});
const live=!!process.env.DABSTEB_ENTITY_LIVE;
const initial='Можешь найти информацию по персонажу Аха, найди все возможные по ней гайды и напиши их, как собрать персонажа, какие команды нужны для F2P и P2W, конусы, артефакты и рекомендуемые статы';
async function params(model:string,requests:RequestContextDiagnostic[]):Promise<Omit<StreamParams,'messages'>>{
  const p={endpoint:'http://localhost:11434/api/chat',providerId:'ollama',protocol:'ollama' as const,model,signal:AbortSignal.timeout(300000),onRequest:(d:RequestContextDiagnostic)=>requests.push(d)};
  const cap=await resolveModelCapabilities(p);const reasoning=cap.thinkingSupport===true?{capability:{endpoint:p.endpoint,providerId:p.providerId,model,adapter:'ollama' as const,choices:[{id:'off',label:'Off',value:false}],source:'provider metadata'},choice:'off'}:undefined;
  return {...p,reasoning};
}
async function executeResearch(model:string,question:string,options:{task?:TaskIntent;prepared?:ResearchReport;history?:{role:'user'|'assistant';content:string}[];suffix:string;archiveOnly?:boolean}){
  const start=performance.now(),diagnostics:RequestContextDiagnostic[]=[];const p=await params(model,diagnostics);const modelReadyMs=performance.now()-start;
  const task=options.task||analyzeIntent(question,options.history);let report:ResearchReport|undefined;let calls=0;
  const settings={...structuredClone(DEFAULT_SETTINGS),searchOptions:{...DEFAULT_SETTINGS.searchOptions,paidRequestLimit:0,includeImages:false,includeVideos:false}};
  const runner=createResearchRunner({question:task.question,task,history:options.history||[],mode:'smart',settings:()=>settings,signal:p.signal!,model:p,prepared:options.prepared,directory:null,execute:async(...args)=>{calls++;if(options.archiveOnly)throw new Error('Archived check may not fetch new material');return executeTool(...args);},report:r=>{report=r;}});
  const researchStart=performance.now();await runner([task.searchTopic]);const researchMs=performance.now()-researchStart;
  const answerStart=performance.now();const answer=await runner.sourceAnswer();const answerMs=performance.now()-answerStart;
  const proof={model,question,task,answer,report,diagnostics,executeCalls:calls,modelReadyMs,researchMs,answerMs,totalMs:performance.now()-start,nativeNetworkBoundary:false};
  writeFileSync('artifacts/identity-live-'+options.suffix+'.json',JSON.stringify(proof,null,2));
  expect(answer).toBeTruthy();expect(answer).not.toMatch(/^\s*(?:```json)?\s*\{/u);
  for(const d of diagnostics)expect(d.estimatedInputTokens).toBeLessThanOrEqual(d.inputBudget!);
  return proof;
}
for(const model of ['lfm2.5:24b','qwen3.5:9b-q4_K_M']){it.skipIf(!live)(`${model} completes actual target research and reuses it on the explicit correction`,async()=>{
  const tag=model.split(':')[0];const first=await executeResearch(model,initial,{suffix:tag+'-A'});
  expect(first.task.subject?.name).toBe('Аха');expect(first.task.subject?.domain).toBe('Honkai Star Rail');expect(first.report).toBeDefined();expect(subjectCells(first.report!).length).toBeGreaterThanOrEqual(3);expect(first.answer).toContain('https://');expect(first.answer).not.toMatch(/Анемо|Genshin|Ахерон/iu);
  for(const source of first.report!.sources)expect(matchTarget(first.task.subject!,source).status).toBe('matched');
  expect(first.report!.plan.queries.every(q=>containsName(q,first.task.subject!.aliases))).toBe(true);
  const question='Я имею в виду аху из хср';const task=analyzeIntent(question,[{role:'user',content:initial},{role:'assistant',content:first.answer!}],first.task);
  const second=await executeResearch(model,question,{task,prepared:first.report,history:[{role:'user',content:initial},{role:'assistant',content:first.answer!}],suffix:tag+'-B'});
  expect(second.task.id).toBe(first.task.id);expect(second.task.goal).toBe('guide');expect(second.executeCalls).toBe(0);expect(second.researchMs).toBeLessThan(3000);expect(second.answerMs).toBeLessThan(3000);expect(second.answer).toContain('https://');

},600000);
it.skipIf(!live)(model+' translates or safely bounds a real English source without inventing names',async()=>{
  const archived=restoreResearch(JSON.parse(readPrivateFixture('identity-user-case.json')).at(-1).report)!;
  const task=analyzeIntent(initial);const h=await executeResearch(model,initial,{task,prepared:archived,suffix:model.split(':')[0]+'-H-English',archiveOnly:true});
  expect(h.diagnostics.length).toBeGreaterThan(0);expect(h.answer).toContain('https://');expect(h.answer).not.toMatch(/Анемо|Genshin/iu);expect(h.report!.presentation!.cells.length>0||h.report!.presentation!.unavailable).toBe(true);expect(h.answer).not.toContain('оригинальная цитата; проверенный перевод недоступен');
},350000);
}

it.skipIf(!live)('separates Acheron, an unknown Genshin name, and an unknown entity using real search',async()=>{
  const model='qwen3.5:9b-q4_K_M';
  for(const [suffix,question] of [['C','Найди гайд по персонажу Ахерон из Honkai Star Rail, конусы и команды'],['D','Найди актуальную сборку персонажа Мита из Genshin Impact с F2P-командами'],['E','Найди гайд по персонажу Ззкворт из Honkai Star Rail']] as const){
    const proof=await executeResearch(model,question,{suffix});expect(proof.task.subject).toBeDefined();
    if(suffix==='C'){expect(proof.task.subject?.name).toBe('Ахерон');expect(proof.answer).not.toMatch(/###\s*Аха|Aeon Aha/iu);}
    if(suffix==='D')expect(proof.answer).not.toMatch(/Мита.{0,60}(?:Анемо|Пиро|Крио|Электро)/iu);
    if(suffix==='E')expect(proof.answer).toContain('Не удалось надёжно установить');
  }
},650000);
it.skipIf(!live)('extracts the user actual read article with no new network and refreshes the same target on request',async()=>{
  const previous=JSON.parse(readPrivateFixture('identity-user-case.json')).at(-1);const original=restoreResearch(previous.report)!;
  const task=analyzeIntent(initial);const proof=await executeResearch('qwen3.5:9b-q4_K_M',initial,{task,prepared:original,suffix:'F-archived',archiveOnly:true});expect(proof.executeCalls).toBe(0);expect(subjectCells(proof.report!).length).toBeGreaterThanOrEqual(4);expect(proof.answer).toContain('showgamer.com');
  const fresh=analyzeIntent('найди более свежее',[],task);const refreshed=await executeResearch('qwen3.5:9b-q4_K_M','найди более свежее',{task:fresh,prepared:proof.report,suffix:'G'});expect(refreshed.task.id).toBe(task.id);expect(refreshed.task.subject?.name).toBe(task.subject?.name);expect(refreshed.executeCalls).toBeGreaterThan(0);
},600000);
