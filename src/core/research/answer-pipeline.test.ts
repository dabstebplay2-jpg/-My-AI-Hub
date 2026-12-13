import {beforeEach,expect,it,vi} from 'vitest';
import {request} from '../native';
import {DEFAULT_SETTINGS} from '../types';
import {capabilitiesFromMetadata} from '../model-capabilities';
import {streamToolAgent} from '../tool-agent';
import {runResearch,resetResearchCache} from './runtime';
import {resetSearchCaches} from './providers';
import {createResearchRunner} from './session';
import {systemTime} from '../time-context';
import {analyzeIntent} from '../intent';
import type {PublicFetcher} from './public-network';
import type {executeTool} from '../tools';
vi.mock('../native',async original=>({...await original<object>(),request:vi.fn()}));
beforeEach(()=>{vi.resetAllMocks();resetResearchCache();resetSearchCaches();});
it.each([false,true])('search → reading → evidence → model produces a substantive final answer (failed page: %s)',async failed=>{
 const question='Найди актуальные баннеры Genshin Impact на 15 ноября 2026 года.';
 const settings={...structuredClone(DEFAULT_SETTINGS),searchProvider:'searxng' as const,apiKeys:{searxng:'http://localhost:6080'},searchOptions:{paidRequestLimit:0,includeImages:false,includeVideos:false}};
 const rows=Array.from({length:12},(_,i)=>({url:`https://source${i}.example.org/genshin-banners`,title:`Баннеры Genshin Impact: расписание ${i}`,content:'Баннер Альфа действует с 10 по 30 ноября 2026 года.',publishedDate:'2026-11-14'}));
 let searches=0,generations=0;
 vi.mocked(request).mockImplementation(async(url)=>{
  if(String(url).includes(':6080')){searches++;return Response.json({results:rows});}
  generations++;return new Response(JSON.stringify({message:{content:'На 15 ноября доступен тестовый баннер Альфа: он действует с 10 по 30 ноября 2026 года. Это подтверждено прочитанным расписанием. [1](https://source0.example.org/genshin-banners)'},done:true})+'\n');
 });
 const fetcher:PublicFetcher=async url=>{if(failed&&url.includes('source1.'))throw new Error('HTTP 403');return {url,mime:'text/html',bytes:new TextEncoder().encode('<html><head><title>Баннеры Genshin Impact: расписание</title><meta property="article:published_time" content="2026-11-14"></head><body><main><h1>Баннеры Genshin Impact</h1><p>Тестовый баннер Альфа действует с 10 по 30 ноября 2026 года. В нём доступен персонаж Альфа.</p><p>Это расписание события Genshin Impact. Указанный период включает 15 ноября; сведения о следующем периоде не подтверждены.</p><p>Тестовый материал проверяет цепочку исследования и не является реальным расписанием игры.</p></main></body></html>')};};
 const task=analyzeIntent(question,[],undefined,{clock:systemTime(new Date('2026-11-15T10:00:00+03:00'),'Europe/Moscow')});
 const report=await runResearch({question,task,history:[],mode:'smart',settings,signal:new AbortController().signal,fetcher});
 expect(report.sources.length).toBeGreaterThan(1);expect(report.documents.some(d=>d.status==='read')).toBe(true);expect(report.evidence.length).toBeGreaterThan(1);if(failed)expect(report.documents.some(d=>d.status==='unavailable')).toBe(true);
 const model={endpoint:'http://localhost:11434/api/chat',providerId:'ollama',protocol:'ollama' as const,model:'test',capabilities:capabilitiesFromMetadata({endpoint:'http://localhost:11434/api/chat',model:'test'},'ollama',{context_length:4096}),signal:new AbortController().signal};
 const execute=vi.fn<typeof executeTool>();let saved=report;
 const runner=createResearchRunner({question,task,history:[],mode:'smart',settings:()=>settings,model,signal:model.signal,directory:null,execute,prepared:report,report:r=>{saved=r;}});
 await runner(report.plan.queries);const before=searches;let answer='';
 for await(const c of streamToolAgent({...model,messages:[{role:'user',content:question}]},{tools:()=>[],execute:async()=>{throw new Error('No tools during answer synthesis');},research:runner}))if(c.type==='content')answer+=c.text;
 expect(answer).toContain('доступен тестовый баннер Альфа');expect(answer).toContain('30 ноября');expect(answer).toContain('](https://source0.example.org/genshin-banners)');expect(answer).not.toMatch(/Сводка доказательств|Дальнейшее исследование недоступно/u);expect(searches).toBe(before);expect(execute).not.toHaveBeenCalled();expect(generations).toBe(1);expect(saved.answerGeneration?.status).toBe('partial');
});
