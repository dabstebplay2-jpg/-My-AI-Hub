import type {AppSettings} from '../types';
import type {ChatMessage,StreamParams} from '../providers/openai-compatible';
import type {executeTool,ToolResult} from '../tools';
import {fallbackPlan} from './planner';
import {MODE_LIMITS,type ResearchMode,type ResearchReport} from './types';
import {researchContext,evidenceFor} from './runtime';
import {canonicalPublic,primarySource,rankSources} from './ranking';
import {relevantExcerpts,requestedFacets} from './excerpts';
import {fetchPublic,type PublicFetcher} from './public-network';
import {webForbidden,contextualWebIntent} from '../web-intent';
import {indexEvidence,evidencePacket,evidenceGaps,evidenceAnswer,auditGrounding} from './evidence';
import {queryRelevant} from './planner';
import {publicSearchText} from '../intent';
import {subjectExtractionReady,groundedSubjectAnswer} from './subject-answer';
import {matchTarget} from '../entity-target';
import {synthesizeResearch} from './synthesis';
import {errorMessage} from '../types';

export function mergeResearchReports(previous:ResearchReport,next:ResearchReport):ResearchReport{
  const sources=[...previous.sources];
  let number=Math.max(0,...sources.map(source=>source.id))+1;
  for(const source of next.sources){const index=sources.findIndex(old=>old.url===source.url);if(index>=0)sources[index]={...sources[index],...source,id:sources[index].id,readStatus:sources[index].readStatus==='read'&&source.readStatus==='snippet'?'read':source.readStatus};else if(sources.length<60)sources.push({...source,id:number++});}
  const evidence=new Map(previous.evidence.map(fact=>[fact.url+'\n'+fact.text,fact]));
  for(const fact of next.evidence){const source=sources.find(source=>source.url===fact.url);if(source&&!evidence.has(fact.url+'\n'+fact.text))evidence.set(fact.url+'\n'+fact.text,{...fact,id:`s${source.id}e${evidence.size+1}`,sourceId:source.id});}
  return {...next,presentation:next.presentation||previous.presentation,steps:[...new Map([...previous.steps,...next.steps].map(s=>[s.id,s])).values()],sources,evidence:[...evidence.values()].slice(-600),documents:[...new Map([...previous.documents,...next.documents].map(document=>[document.requestedUrl||document.url,document])).values()].slice(-60),images:[...new Map([...previous.images,...next.images].map(item=>[item.url,item])).values()],videos:[...new Map([...previous.videos,...next.videos].map(item=>[item.url,item])).values()],requests:previous.requests+next.requests,paidRequests:previous.paidRequests+next.paidRequests,attempts:(previous.attempts??0)+(next.attempts??0),status:next.status==='unavailable'&&sources.length?'partial':next.status};
}

export function researchCoverageGaps(report:ResearchReport):string[]{
  if(report.plan.kind==='news'){
    const read=report.sources.filter(s=>s.readStatus==='read'&&!s.collection&&s.publishedAt&&s.dateConfidence!=='unknown').length;
    return read<(report.plan.requestedCount||3)?[`Подтверждено датированных публикаций: ${read}; нужно ${report.plan.requestedCount||3}.`,...report.gaps.slice(0,3)]:evidenceGaps(report);
  }
  const question=report.plan.intent||report.plan.question;
  const facets=requestedFacets(question);
  if(!report.plan.entities.length||!facets.length)return evidenceGaps(report);
  return report.plan.entities.flatMap(entity=>{
    const key=entity.toLowerCase().replace(/[\s._-]/g,'');
    const documentation=/документац|documentation/iu.test(question);
    const sources=report.sources.filter(source=>source.quality==='primary'&&source.readStatus==='read'&&(!documentation||/\/\/docs\.|\/docs(?:\/|$)|\/tools\/server\//i.test(source.url))&&(source.url+' '+source.title).toLowerCase().replace(/[\s._-]/g,'').includes(key));
    const evidence=report.evidence.filter(fact=>sources.some(source=>source.id===fact.sourceId)).map(fact=>fact.text).join('\n');
    return facets.filter(facet=>!facet.pattern.test(evidence)).map(facet=>entity+': '+facet.name+(documentation?' — нет прочитанного подтверждения в документации':' — нет прочитанного подтверждения'));
  });
}
export function researchSufficient(report:ResearchReport):boolean{
  if(report.plan.task?.subject)return subjectExtractionReady(report);
  if(!report.sources.some(s=>s.readStatus==='read'))return false;
  if(report.plan.kind==='news')return report.sources.filter(s=>s.readStatus==='read'&&!s.collection&&s.publishedAt&&s.dateConfidence!=='unknown').length>=(report.plan.requestedCount||3);
  return (report.plan.entities.length>0||report.documents.some(d=>d.status==='read'))&&researchCoverageGaps(report).length===0;
}
export function partialResearchAnswer(report:ResearchReport|undefined,reason:string):string{
  if(report?.plan.kind==='news'&&!report.sources.some(s=>s.readStatus==='read'&&!s.collection&&s.publishedAt)){
    const period=report.plan.timeRange?` за период ${report.plan.timeRange.startDate||'начала доступных данных'} — ${report.plan.timeRange.endDate}`:'';
    return `Не удалось подтвердить свежие публикации по этой теме${period}. Поиск выполнен, но найденные материалы не прошли проверку даты, релевантности или доступности. Старые и недатированные статьи не включены в подборку. Подробности поиска сохранены в «Работаю».`;
  }
  return report?evidenceAnswer(report,reason):`Исследование завершено частично. ${reason.replace(/[<>]/g,'')} Прочитанных подтверждений недостаточно. Поисковые анонсы и причины недоступности сохранены в «Работаю».`;
}
export function createResearchRunner(options:{question:string;requestText?:string;task?:import('../intent').TaskIntent;history:ChatMessage[];mode:ResearchMode;settings:()=>AppSettings;signal:AbortSignal;model:Omit<StreamParams,'messages'>;instructions?:string;execute:typeof executeTool;directory:string|null;refresh?:boolean;prepared?:ResearchReport;report:(report:ResearchReport)=>void}){
  const saved=!options.refresh&&options.prepared;
  const plan=saved&&options.task?fallbackPlan(options.question,options.history,options.mode,options.task.clock,options.task):saved?saved.plan:undefined;
  const selected=saved&&plan?(options.task?.subject?rankSources(saved.sources,plan,60).map(s=>({...s,id:saved.sources.find(old=>old.url===s.url)?.id||s.id})):saved.sources):[];
  // Keep unrelated results in the original saved run, not in the current
  // task's working report or its "read sources" counter.
  const prepared=saved&&plan?indexEvidence({...saved,fromCache:true,plan,sources:selected,documents:options.task?.subject?saved.documents.filter(d=>selected.some(s=>[d.url,d.requestedUrl].includes(s.url))):saved.documents}):undefined;
  const needsFresh=!!options.task?.followUp&&/(?:свеж|поновее|новее|recent|newer|устар|неактуальн|это\s+стар|не\s+верно\s+для\s+версии)/iu.test(options.task.question.split('; уточнение:').at(-1)||'');
  const reuseFirst=!!prepared&&!needsFresh;
  const cache=new Map<string,ToolResult>();
  let first=true,requests=0,paid=0,networkMs=0,stalled=0;
  const queryKey=(q:string)=>q.toLocaleLowerCase().replace(/[^\p{L}\d]+/gu,' ').trim();
  const seenQueries=new Set(!needsFresh?(saved?saved.plan.queries:[]).map(queryKey):[]);
  let aggregate:ResearchReport|undefined=prepared||undefined;
  const failedReport=(reason:string):ResearchReport=>({id:crypto.randomUUID(),mode:options.mode,plan:fallbackPlan(options.question,options.history,options.mode,options.task?.clock,options.task),sources:[],documents:[],evidence:[],images:[],videos:[],gaps:[reason],conflicts:[],providers:[],steps:[],status:'unavailable',startedAt:new Date().toISOString(),finishedAt:new Date().toISOString(),requests,paidRequests:paid});
  const pages=new Map<string,ToolResult>();
  const pendingPages=new Map<string,Promise<ToolResult>>();
  const forbidden=()=>webForbidden(options.requestText??options.question,options.history);
  const rememberPages=(report:ResearchReport,reuseErrors=true)=>{
    for(const document of report.documents){
      if(document.status!=='read'&&(!reuseErrors||!/HTTP (?:404|429)/.test(document.error||'')))continue;
      const sources=report.sources.filter(source=>[document.url,document.requestedUrl].includes(source.url));
      const result:ToolResult={ok:document.status==='read',text:document.error||'',sources,document};
      for(const url of [document.url,document.requestedUrl])if(url)pages.set(canonicalPublic(url)||url,result);
    }
  };
  if(aggregate)rememberPages(aggregate,false);
  const local=options.model.protocol==='ollama'||options.model.providerId==='ollama';
  const context=()=>aggregate?evidencePacket(aggregate,local?6500:16000):'';
  const stopReason=()=>aggregate&&researchSufficient(aggregate)&&!needsFresh?'Прочитанных сведений достаточно для источникового ответа; обозначь пробелы.':stalled>=2?'Два дополнительных поиска не дали новых подходящих материалов. Используй сохранённые результаты.':requests>=MODE_LIMITS[options.mode].requests*2||networkMs>=MODE_LIMITS[options.mode].seconds*1000?'Достигнут общий бюджет поиска этой задачи. Уже найденные материалы сохранены.':undefined;
  const blocked=():ToolResult|undefined=>{
    options.signal.throwIfAborted();
    if(forbidden())return {ok:false,text:'Веб-поиск запрещён пользователем.',sources:[]};
    const reason=stopReason();return reason?{ok:false,text:reason,sources:aggregate?.sources||[],research:aggregate}:undefined;
  };
  const observe=(result:ToolResult)=>{
    const document=result.document;if(!document)return;
    const report:ResearchReport=aggregate?structuredClone(aggregate):{id:crypto.randomUUID(),mode:options.mode,plan:fallbackPlan(options.question,options.history,options.mode,options.task?.clock,options.task),sources:[],documents:[],evidence:[],images:[],videos:[],gaps:[],conflicts:[],providers:[],steps:[],status:'partial',startedAt:new Date().toISOString(),requests:0,paidRequests:0};
    const url=canonicalPublic(document.url)||document.url;
    report.documents=[...report.documents.filter(old=>old.url!==url),{...document,url}].slice(-60);
    let source=report.sources.find(source=>source.url===url);
    if(!source){source={id:Math.max(0,...report.sources.map(source=>source.id))+1,url,title:document.title,snippet:'',retrievedAt:document.retrievedAt,quality:primarySource(url)?'primary':'secondary',score:1};report.sources.push(source);}
    source.readStatus=document.status==='read'?'read':'unavailable';source.author=document.author;source.publishedAt=document.publishedAt;source.updatedAt=document.updatedAt;source.eventDate=document.eventDate;source.collection=document.collection;source.dateSource=document.dateSource;source.dateConfidence=document.dateConfidence;
    if(options.task?.subject)source.entityMatch=matchTarget(options.task.subject,source,document.status==='read'?document:undefined);
    report.evidence=report.evidence.filter(fact=>fact.sourceId!==source.id);
    if(document.status==='read'&&(!options.task?.subject||source.entityMatch?.status==='matched'))report.evidence.push(...evidenceFor(document,source,options.question));
    else report.gaps=[...new Set([...report.gaps,`${url}: ${document.error||'Страница недоступна.'}`])].slice(-30);
    report.requests=Math.max(report.requests,requests);report.status=researchSufficient(report)?'complete':'partial';
    aggregate=indexEvidence(report);options.report(aggregate);
  };
  const search=async(queries:string[])=>{
    if(options.settings().enabledTools.web_search===false)return {ok:false,text:'Веб-поиск выключен в настройках → Инструменты.',sources:[]};
    if(forbidden())throw new Error('Веб-поиск запрещён пользователем.');
    if(!contextualWebIntent(options.question,options.history).trim())throw new Error('Укажите тему для поиска.');
    const secrets=Object.values(options.settings().apiKeys).filter(s=>s.length>6);
    const clean=[...new Set(queries.filter(q=>!secrets.some(s=>q.includes(s))).map(publicSearchText).filter(q=>queryRelevant(q,publicSearchText(contextualWebIntent(options.question,options.history)))))].slice(0,5);
    const key=JSON.stringify([...clean].sort());
    const cached=cache.get(key);if(cached){if(aggregate){options.report(aggregate);return {...cached,research:aggregate,sources:aggregate.sources,text:researchContext(aggregate,options.model.protocol==='ollama'||options.model.providerId==='ollama')};}return cached;}
    if(first&&prepared&&reuseFirst){first=false;const ready:ToolResult={ok:prepared.sources.length>0,text:evidencePacket(prepared,local?6500:16000),sources:prepared.sources,research:prepared};cache.set(key,ready);options.report(prepared);return ready;}
    first=false;options.signal.throwIfAborted();
    const refusal=blocked();if(refusal)return refusal;
    if(clean.length&&clean.every(q=>seenQueries.has(queryKey(q))))return {ok:false,text:'Эти запросы уже выполнены. Сначала используй извлечённые сведения.',sources:aggregate?.sources||[],research:aggregate};
    clean.forEach(q=>seenQueries.add(queryKey(q)));
    const settings=options.settings();
    const configured:AppSettings={...settings,searchOptions:{...settings.searchOptions,paidRequestLimit:Math.max(0,(settings.searchOptions?.paidRequestLimit??2)-paid)}};
    const previous=needsFresh?undefined:aggregate;
    const started=Date.now();
    let ready:ToolResult;
    try{ready=await options.execute('web_search',{queries:clean,intent:options.question,history:options.history,mode:options.mode,researchOptions:{model:options.model,requestText:options.requestText,task:options.task,maxRequests:MODE_LIMITS[options.mode].requests*2-requests,onUpdate:report=>{aggregate=previous?mergeResearchReports(previous,report):report;options.report(aggregate);},refresh:options.refresh}},options.directory,configured,options.signal);}
    catch(error){options.signal.throwIfAborted();requests++;aggregate=aggregate||failedReport(errorMessage(error));options.report(aggregate);return {ok:false,text:errorMessage(error),sources:aggregate.sources,research:aggregate};}
    finally{networkMs+=Date.now()-started;}
    requests+=ready.research?.fromCache?0:ready.research?.requests||1;paid+=ready.research?.fromCache?0:ready.research?.paidRequests||0;
    if(!ready.research){const base=failedReport(ready.ok?'':ready.text);ready.research={...base,status:ready.sources.length?'partial':'unavailable',gaps:ready.ok?[]:base.gaps,sources:ready.sources.map((source,index)=>({...source,id:index+1,score:1,readStatus:'snippet' as const,quality:primarySource(source.url)?'primary' as const:'secondary' as const,retrievedAt:new Date().toISOString()}))};}
    if(ready.research){aggregate=indexEvidence(previous?mergeResearchReports(previous,ready.research):ready.research);ready.research=aggregate;ready.sources=aggregate.sources;ready.text=evidencePacket(aggregate,local?6500:16000);}
    if(previous&&aggregate){const old=new Set(previous.documents.filter(d=>d.status==='read').map(d=>d.url));stalled=aggregate.documents.some(d=>d.status==='read'&&!old.has(d.url))?0:stalled+1;}
    cache.set(key,ready);
    if(ready.research){rememberPages(ready.research);options.report(ready.research);}return ready;
  };
  const readPage=async(url:string,focus?:string):Promise<ToolResult>=>{
    if(forbidden())return {ok:false,text:'Чтение веб-страниц запрещено инструкцией пользователя.',sources:[]};
    if(options.settings().enabledTools.read_webpage===false)return {ok:false,text:'Чтение веб-страниц выключено в настройках → Инструменты.',sources:[]};
    const key=canonicalPublic(url)||url;
    let ready=pages.get(key);
    if(!ready&&pendingPages.has(key))ready=await pendingPages.get(key);
    if(!ready){
      const refusal=blocked();if(refusal)return refusal;
      let release!:(result:ToolResult)=>void;
      pendingPages.set(key,new Promise<ToolResult>(resolve=>{release=resolve;}));
      const started=Date.now();requests++;
      let firstFetch=true;
      const fetcher:PublicFetcher=(url,kind,signal)=>{
        if(firstFetch)firstFetch=false;
        else {if(requests>=MODE_LIMITS[options.mode].requests*2)throw new Error('Достигнут общий бюджет поиска и чтения страниц.');requests++;}
        return fetchPublic(url,kind,signal);
      };
      try{ready=await options.execute('read_webpage',{url,focus:focus||options.question,readOptions:{fetcher}},options.directory,options.settings(),options.signal);}
      catch(error){options.signal.throwIfAborted();ready={ok:false,text:String(error),sources:[]};}
      finally{networkMs+=Date.now()-started;release(ready||{ok:false,text:'Чтение прервано.',sources:[]});pendingPages.delete(key);}
      pages.set(key,ready);observe(ready);
    }
    if(ready.document?.status==='read'){
      const document=ready.document;
      return {...ready,text:`Прочитана страница ${document.url}\nЗаголовок: ${document.title}\n\n${relevantExcerpts([document.text,...document.tables].join('\n\n'),focus||options.question,6500)}`};
    }
    return ready;
  };
  const finalAnswer=async(model:Omit<StreamParams,'messages'>=options.model)=>{
    if(!aggregate&&(requests>0||!first)){aggregate=failedReport('Не удалось получить читаемые материалы.');options.report(aggregate);}
    if(!aggregate)return null;
    if(aggregate.sources.length&&!aggregate.documents.length&&aggregate.status!=='unavailable'&&options.mode!=='fast'&&options.settings().enabledTools.read_webpage!==false&&!stopReason())return null;
    const report=aggregate;
    return synthesizeResearch(report,model,{instructions:options.instructions,conversation:options.history,onUpdate:answerGeneration=>{aggregate={...report,answerGeneration};options.report(aggregate);}});
  };
  return Object.assign(search,{readPage,observe,context,stopReason,finalAnswer,sourceAnswer:()=>aggregate?.plan.task?.subject?groundedSubjectAnswer(aggregate,options.model,{instructions:options.instructions,presentation:value=>{if(aggregate){aggregate={...aggregate,presentation:value};options.report(aggregate);}}}):Promise.resolve(null),limited:()=>!!aggregate&&aggregate.status!=='complete',needsEvidence:()=>aggregate?researchCoverageGaps(aggregate):[],partialAnswer:(reason:string)=>partialResearchAnswer(aggregate,reason),auditAnswer:(answer:string)=>aggregate?auditGrounding(answer,aggregate):[],groundedAnswer:()=>aggregate?evidenceAnswer(aggregate):''});
}
export function mergeResearchMedia(current:ResearchReport|undefined,result:ToolResult,question:string,mode:ResearchMode):ResearchReport|undefined{
  if(!result.media?.length)return current;
  const report=current||{id:crypto.randomUUID(),mode,plan:fallbackPlan(question),sources:result.sources.map((source,index)=>({...source,id:index+1,score:1,quality:'unknown' as const,retrievedAt:new Date().toISOString()})),documents:[],evidence:[],images:[],videos:[],gaps:[],conflicts:[],providers:[],steps:[],status:'complete' as const,startedAt:new Date().toISOString(),finishedAt:new Date().toISOString(),requests:0,paidRequests:0};
  return {...report,images:[...new Map([...report.images,...result.media.filter(item=>item.kind==='image')].map(item=>[item.url,item])).values()],videos:[...new Map([...report.videos,...result.media.filter(item=>item.kind==='video')].map(item=>[item.url,item])).values()]};
}
