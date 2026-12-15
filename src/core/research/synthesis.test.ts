import {beforeEach,expect,it,vi} from 'vitest';
import {streamChat,type StreamParams} from '../providers/openai-compatible';
import {capabilitiesFromMetadata} from '../model-capabilities';
import {estimateRequestTokens} from '../generation-policy';
import {DEFAULT_SETTINGS} from '../types';
import {systemTime} from '../time-context';
import {fallbackPlan,searchTerms} from './planner';
import {rankSources} from './ranking';
import {answerEvidence,extractiveResearchAnswer,synthesisPacket,synthesizeResearch} from './synthesis';
import {auditCitations} from './runtime';
import {createResearchRunner} from './session';
import {restoreResearch} from './restore';
import type {AnswerGeneration,ResearchReport} from './types';
import type {executeTool} from '../tools';
vi.mock('../providers/openai-compatible',async original=>({...await original<object>(),streamChat:vi.fn()}));
const question='Найди актуальные баннеры Genshin Impact на 15 ноября 2026 года. Используй веб-поиск, проверь даты публикаций и укажи источники.';
export function fixtureReport():ResearchReport{
 const plan=fallbackPlan(question,[],'smart',systemTime(new Date('2026-11-15T12:00:00+03:00'),'Europe/Moscow'));
 const sources=[1,2].map(id=>({id,url:`https://source${id}.example.org/genshin-banners`,title:'Баннеры Genshin Impact: расписание',snippet:'Баннер Альфа и баннер Бета: проверка дат',score:10,quality:'secondary' as const,readStatus:'read' as const,retrievedAt:'2026-11-15',publishedAt:'2026-11-14'}));
 const documents=sources.map((source,i)=>({url:source.url,title:source.title,text:`Тестовый баннер ${i?'Бета':'Альфа'} в Genshin Impact действует с 10 по 30 ноября 2026 года. В этом баннере доступен персонаж ${i?'Бета':'Альфа'}; после окончания периода его получение не подтверждено.`,headings:[],tables:[],pages:1,status:'read' as const,retrievedAt:'2026-11-15',publishedAt:source.publishedAt}));
 return {id:'test-report',mode:'smart',plan,sources,documents,evidence:documents.map((d,i)=>({id:'e'+i,sourceId:i+1,url:d.url,text:d.text,kind:'excerpt',numbers:['10','30','2026']})),claims:[{id:'lossy-claim',subject:'Genshin Impact',aspect:'По исходному вопросу',statement:'Баннеры, ивенты и обновления на одной шкале.',evidenceIds:[],sourceIds:[1],status:'partial'}],images:[],videos:[],gaps:[],conflicts:[],providers:[],steps:[],status:'complete',startedAt:'2026-11-15',finishedAt:'2026-11-15',requests:12,paidRequests:0};
}
const model:Omit<StreamParams,'messages'>={providerId:'ollama',protocol:'ollama',endpoint:'http://localhost:11434/api/chat',model:'fixture',capabilities:capabilitiesFromMetadata({endpoint:'http://localhost:11434/api/chat',model:'fixture'},'ollama',{context_length:4096}),signal:new AbortController().signal};
const good='На 15 ноября в тестовом расписании действуют баннеры Альфа и Бета: оба доступны с 10 по 30 ноября 2026 года. [1](https://source1.example.org/genshin-banners) [2](https://source2.example.org/genshin-banners)';
beforeEach(()=>{vi.resetAllMocks();vi.mocked(streamChat).mockImplementation(async function*(){yield {type:'content',text:good};});});
it('turns actual page evidence into a substantive cited answer instead of a lossy claim summary',async()=>{
 const report=fixtureReport(),states:AnswerGeneration[]=[];
 const result=await synthesizeResearch(report,model,{onUpdate:s=>states.push(s)});
 expect(result.text).toContain('действуют баннеры Альфа и Бета');expect(result.text).not.toContain('Сводка доказательств');expect(result.status).toBe('partial');
 const sent=vi.mocked(streamChat).mock.calls[0][0];expect(sent.tools).toEqual([]);expect(JSON.stringify(sent.messages)).toContain('доступен персонаж Бета');expect(JSON.stringify(sent.messages)).not.toContain('Баннеры, ивенты и обновления на одной шкале');expect(states.at(-1)?.status).toBe('partial');
 expect(estimateRequestTokens(sent.messages)+sent.maxOutputTokens!+409).toBeLessThanOrEqual(4096);
});
it('answers from available pages when another source is unavailable',async()=>{
 const report=fixtureReport();report.status='partial';report.documents[1]={...report.documents[1],status:'unavailable',text:'',error:'HTTP 403'};report.sources[1].readStatus='unavailable' as never;
 vi.mocked(streamChat).mockImplementation(async function*(){yield {type:'content',text:'Баннер Альфа действует с 10 по 30 ноября 2026 года. [1](https://source1.example.org/genshin-banners) Второй вариант по доступным материалам подтвердить не удалось.'};});
 const result=await synthesizeResearch(report,model);expect(result.text).toContain('Баннер Альфа действует');expect(result.text).not.toContain('403');expect(result.status).toBe('partial');
});
it('does not manufacture facts from irrelevant sources or a failed search',async()=>{
 const report=fixtureReport();report.sources=report.sources.map(s=>({...s,title:'Промокоды другой игры',snippet:'Коды и реклама',url:s.url.replace('genshin-banners','codes')}));
 expect(answerEvidence(report)).toEqual([]);expect((await synthesizeResearch(report,model)).text).toContain('Не удалось прочитать');expect(streamChat).not.toHaveBeenCalled();
 report.sources=[];report.documents=[];report.evidence=[];report.status='unavailable';const result=await synthesizeResearch(report,model);expect(result.status).toBe('error');expect(result.text).toContain('Не удалось получить подходящие источники');expect(result.text).not.toContain('Альфа');
});
it('preserves useful evidence and the real string error when generation fails, and retries without searching',async()=>{
 const report=fixtureReport();let persisted=report;
 vi.mocked(streamChat).mockImplementation(async function*(){throw 'connection reset by peer';});
 const execute=vi.fn<typeof executeTool>();
 const runner=createResearchRunner({question,history:[],mode:'smart',model,settings:()=>structuredClone(DEFAULT_SETTINGS),signal:model.signal!,directory:null,prepared:report,execute,report:r=>{persisted=r;}});
 await runner(['Genshin Impact banners']);
 const failed=await runner.finalAnswer();expect(failed!.text).toContain('Альфа');expect(failed!.text).not.toContain('connection reset');expect(persisted.answerGeneration).toMatchObject({status:'error',error:'connection reset by peer',retryable:true});expect(persisted.documents).toHaveLength(2);
 const restored=restoreResearch(JSON.parse(JSON.stringify(persisted)))!;expect(restored.answerGeneration?.retryable).toBe(true);
 vi.mocked(streamChat).mockImplementation(async function*(){yield {type:'content',text:good};});
 const retry=createResearchRunner({question,history:[],mode:'smart',model,settings:()=>structuredClone(DEFAULT_SETTINGS),signal:model.signal!,directory:null,prepared:restored,execute,report:r=>{persisted=r;}});
 await retry(['Genshin Impact banners']);expect((await retry.finalAnswer())!.text).toContain(good);expect(execute).not.toHaveBeenCalled();expect(persisted.answerGeneration?.status).toBe('partial');
});
it('budgets relevant facts from a large report for a small context and excludes noise',()=>{
 const report=fixtureReport();report.evidence.unshift(...Array.from({length:100},(_,i)=>({id:'noise'+i,sourceId:1,url:report.sources[0].url,text:'Advertising unrelated newsletter navigation content. '.repeat(30),kind:'excerpt' as const,numbers:[]})));
 const facts=answerEvidence(report);const packet=synthesisPacket(report,facts,1250);expect(packet).toContain('баннер');expect(packet).toContain('30 ноября');expect(packet).not.toContain('Advertising unrelated');expect(estimateRequestTokens([{role:'user',content:packet}])).toBeLessThanOrEqual(1250);
});
it.each(['brief','detailed'] as const)('respects the requested %s answer depth',async depth=>{
 const report=fixtureReport();report.plan.question+=(depth==='brief'?' Ответь кратко.':' Ответь подробно.');report.plan.task=undefined;
 const result=await synthesizeResearch(report,model);expect(result.text).toContain('Альфа');expect(vi.mocked(streamChat).mock.calls[0][0].responsePlan?.depth).toBe(depth);
});
it('does not substitute an intermediate report for the final answer',async()=>{
 vi.mocked(streamChat).mockImplementation(async function*(){yield {type:'content',text:'[Сводка доказательств: 12 источников, 4 прочитано, 39 фрагментов]'};});
 const states:AnswerGeneration[]=[];const result=await synthesizeResearch(fixtureReport(),model,{onUpdate:s=>states.push(s)});
 expect(result.text).toContain('Тестовый баннер');expect(result.text).not.toContain('Сводка доказательств');expect(result.text).not.toContain('Дальнейшее исследование недоступно');expect(states.at(-1)?.retryable).toBe(true);
});
it('rejects invented numeric claims even when the model attaches a real citation',async()=>{
 vi.mocked(streamChat).mockImplementation(async function*(){yield {type:'content',text:'Баннер Альфа гарантированно выдаёт 999999 наград. [1](https://source1.example.org/genshin-banners)'};});
 const result=await synthesizeResearch(fixtureReport(),model);expect(result.text).not.toContain('999999');expect(result.text).toContain('30 ноября');
});
function singleArticle(question:string,text:string,url='https://news.example/ai-release'):ResearchReport{
 const report=fixtureReport();
 report.plan=fallbackPlan(question,[],'smart',systemTime(new Date('2026-11-15T12:00:00+03:00'),'Europe/Moscow'));
 report.sources=[{...report.sources[0],url,title:'Python and artificial intelligence',snippet:text,publishedAt:'2026-11-14T09:00:00+03:00'}];
 report.documents=[{...report.documents[0],url,text,title:report.sources[0].title}];
 report.evidence=[];report.claims=[];
 return report;
}
it('distinguishes dotted versions without requiring a version prefix',async()=>{
 const text='Обновление Python 3.13.4 содержит несколько исправлений и улучшений стандартной библиотеки.';
 const report=singleArticle('Что известно о Python?',text);
 vi.mocked(streamChat).mockImplementationOnce(async function*(){yield {type:'content',text:text.replace('3.13.4','9.99.9')+' [1]'};})
   .mockImplementation(async function*(){yield {type:'content',text:text+' [1]'};});
 const result=await synthesizeResearch(report,model);
 expect(streamChat).toHaveBeenCalledTimes(2);
 expect(result.text).toContain('Python 3.13.4');
 expect(result.text).not.toContain('9.99.9');
});
it('accepts a publication date found only in the cited article metadata',async()=>{
 const text='Исследователи искусственного интеллекта представили модель ИИ для перевода текста на разные языки.';
 const report=singleArticle('Новости ИИ за вчера',text);
 vi.mocked(streamChat).mockImplementation(async function*(){yield {type:'content',text:'2026-11-14 '+text+' [1]'};});
 const result=await synthesizeResearch(report,model);
 expect(streamChat).toHaveBeenCalledOnce();
 expect(result.text).toContain('2026-11-14 '+text);
});
it('validates generated links with balanced parentheses and keeps rejecting unrelated links',async()=>{
 const url='https://en.wikipedia.org/wiki/AI_(disambiguation)';
 const text='В английском языке аббревиатура AI может обозначать искусственный интеллект.';
 const report=singleArticle('Что такое ИИ?',text,url);
 vi.mocked(streamChat).mockImplementation(async function*(){yield {type:'content',text:text+' [1]'};});
 const result=await synthesizeResearch(report,model);
 expect(streamChat).toHaveBeenCalledOnce();
 expect(result.text).toContain('[1]('+url+')');
 const other='https://example.org/Other_(meaning)';
 expect(auditCitations(result.text+' [2]('+other+')',report)).toEqual([other]);
});
it('labels fast-mode snippets honestly when generation fails',()=>{
 const text='В английском языке аббревиатура AI может обозначать искусственный интеллект.';
 const report=singleArticle('Что такое ИИ?',text);
 report.mode='fast';report.documents=[];report.sources[0].readStatus='snippet';
 const fallback=extractiveResearchAnswer(report);
 expect(fallback).toContain('Поисковый анонс');
 expect(fallback).not.toContain('по прочитанным страницам');
});
it('separates query instructions from topic terms and excludes same-domain irrelevant results',()=>{
 const terms=searchTerms(question);expect(terms).not.toMatch(/используй|проверь|укажи/iu);
 const plan=fixtureReport().plan;expect(plan.queries.every(q=>!/official character|official trailer|проверь|укажи|используй/iu.test(q))).toBe(true);expect(plan.queries.some(q=>/banner|баннер/iu.test(q))).toBe(true);
 const rows=[...fixtureReport().sources,{url:'https://example.org/promocodes',title:'Промокоды Genshin Impact на январь 2026',snippet:'Промокоды игры, а не расписание текущих событий'}];
 expect(rankSources(rows,plan,12).some(s=>s.url.includes('promocodes'))).toBe(false);
});
