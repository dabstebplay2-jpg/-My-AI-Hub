import {syntheticComparisonReport,syntheticUnreadReport} from '../fixtures/research-replay';
import {privateFixturePath,readPrivateFixture} from '../fixtures/private-live-input';
import {expect,it,vi} from 'vitest';
import {writeFileSync} from 'node:fs';
import {groundedCatalogAnswer,researchItems} from './catalog';
import {restoreResearch} from './restore';
import {ollamaCapability} from '../reasoning';
import {getProvider} from '../../config/providers';
import {groundedFactsAnswer} from './facts';
import {groundedComparisonAnswer} from './comparison';
import {DEFAULT_SETTINGS} from '../types';
import {fallbackPlan} from './planner';
import {makeBudget,searchWeb,resetSearchCaches} from './providers';
vi.mock('../native',async original=>({...await original<object>(),request:(url:string,options:RequestInit)=>fetch(url,options)}));
it.skipIf(!process.env.DABSTEB_RESEARCH_LIVE||!privateFixturePath('research-live-ui-manhwa-final.json'))('translates a real Rust-read research catalog with Qwen without permitting invented titles or new searches',async()=>{
  const initial=JSON.parse(readPrivateFixture('research-live-ui-manhwa-final.json'));
  const report=restoreResearch(initial.report)!;expect(report.sources.length).toBeGreaterThan(10);expect(report.documents.filter(doc=>doc.status==='read').length).toBeGreaterThan(5);
  const provider=getProvider('ollama');const model='qwen3.5:9b-q4_K_M';const metadata=await(await fetch('http://localhost:11434/api/show',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model})})).json();
  const capability=ollamaCapability(provider,model,metadata)!;
  const items=researchItems(report);expect(items).toHaveLength(15);
  expect(items.some(item=>/^references|^sources$/i.test(item.name))).toBe(false);
  const answer=await groundedCatalogAnswer(report,{endpoint:provider.endpoint,providerId:'ollama',protocol:'ollama',model,reasoning:{capability,choice:'off'},signal:AbortSignal.timeout(90000)});
  expect(answer).toContain('не измеренный рейтинг');for(const item of items)expect(answer).toContain(item.name.replace(/[\\`*_[\]]/g,char=>'\\'+char));expect(answer).not.toContain('по состоянию на конец ноября');
  writeFileSync('artifacts/research-live-catalog-manhwa.json',JSON.stringify({passed:true,model,thinking:false,sources:report.sources.length,read:report.documents.filter(doc=>doc.status==='read').length,items,answer,note:'Search and page reads were performed in the real Tauri UI; this test reuses those exact documents and performs only bounded local translation. No search is repeated.'},null,2));
},100000);

it('keeps unavailable synthetic pages and media separate from verified facts',()=>{
  const report=restoreResearch(JSON.parse(JSON.stringify(syntheticUnreadReport()))!);
  expect(report).toBeTruthy();
  const answer=groundedFactsAnswer(report!)!;
  expect(report!.images).toHaveLength(1);
  expect(report!.videos).toHaveLength(1);
  expect(answer).toContain('Полный текст страниц получить не удалось');
  expect(answer).toContain('### Поисковые анонсы — текст страниц не прочитан');
  expect(answer).toContain('Неподтверждённое утверждение об озвучке [1]');
  expect(answer).not.toContain('Подтверждённое (официальные источники)');
  expect(report!.sources.every(source=>source.quality!=='primary')).toBe(true);
});
it('compares only the restored synthetic excerpts and does not invent languages or speeds',async()=>{
  const report=restoreResearch(JSON.parse(JSON.stringify(syntheticComparisonReport())))!;
  const answer=await groundedComparisonAnswer(report);
  expect(report.documents).toHaveLength(3);
  expect(answer).toContain('LM Studio');
  expect(answer).toContain('https://lmstudio.fixture.example/api');
  expect(answer).not.toContain('написана на Java');
  expect(answer).not.toContain('~60 токенов/сек');
  expect(answer).not.toContain('‹Card');
});
it.skipIf(!process.env.DABSTEB_RESEARCH_LIVE)('attempts real reserves when an isolated SearXNG test endpoint is unavailable',async()=>{
  resetSearchCaches();const budget=makeBudget('fast',0);const signal=AbortSignal.timeout(30000);
  const results=await searchWeb(fallbackPlan('Популярные манхвы 2026',[],'fast'),{...structuredClone(DEFAULT_SETTINGS),apiKeys:{searxng:'http://127.0.0.1:1'}},'fast',5,budget,signal);
  expect(budget.states.has('searxng')).toBe(true);expect([...budget.states.keys()].some(provider=>provider!=='searxng')).toBe(true);expect(budget.paidRequests).toBe(0);expect(budget.requests).toBeLessThanOrEqual(budget.maxRequests);
  writeFileSync('artifacts/research-live-fallback.json',JSON.stringify({passed:true,sources:results.length,states:[...budget.states.values()],requests:budget.requests,paidRequests:budget.paidRequests,note:'Only the test configuration points SearXNG at a closed port. Docker and the user’s running search service are not stopped. External reserve availability is reported honestly.'},null,2));
},35000);
