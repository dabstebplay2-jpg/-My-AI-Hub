import {request} from '../native';
import {DEFAULT_SEARXNG_URL,readSearchText,searchSearxng} from '../search-transport';
import {runHttpTool} from '../custom-tools';
import type {AppSettings} from '../types';
import {parse} from 'parse5';
import {MODE_LIMITS,type MediaItem,type ProviderState,type ResearchMode,type ResearchSource,type SearchPlan} from './types';
import {canonicalPublic,rankSources} from './ranking';
import {pool,publicUrl} from './public-network';
import {queryRelevant} from './planner';
import {publicSearchText} from '../intent';
export type SearchKind='web'|'image'|'video';
export interface SearchProviderCapabilities {kinds:SearchKind[];dates:'coarse'|'query-only'|'none';language:boolean;region:boolean;resultLimit:boolean;paid:boolean}
// This describes the implemented gateway contract, not unsupported extras of
// an arbitrary custom endpoint. Exact date validation always happens locally.
export const SEARCH_PROVIDER_CAPABILITIES:Record<string,SearchProviderCapabilities>={
  searxng:{kinds:['web','image','video'],dates:'coarse',language:true,region:false,resultLimit:false,paid:false},
  brave:{kinds:['web','image','video'],dates:'query-only',language:false,region:false,resultLimit:true,paid:true},
  serper:{kinds:['web','image','video'],dates:'query-only',language:false,region:false,resultLimit:true,paid:true},
  tavily:{kinds:['web'],dates:'query-only',language:false,region:false,resultLimit:true,paid:true},
  purili:{kinds:['web'],dates:'query-only',language:false,region:false,resultLimit:false,paid:false},
  duckduckgo:{kinds:['web'],dates:'query-only',language:false,region:false,resultLimit:false,paid:false},
  custom:{kinds:['web'],dates:'none',language:false,region:false,resultLimit:false,paid:false},
};
type Row=Record<string,any>;
const rows=(value:unknown):Row[]=>Array.isArray(value)?value.filter(item=>!!item&&typeof item==='object'):[];
const str=(value:unknown)=>typeof value==='string'?value:'';
const plain=(value:unknown)=>str(value).replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim();
const cooldown=new Map<string,{until:number;status:ProviderState}>();
const cache=new Map<string,{until:number;items:Row[];status:ProviderState}>();
export interface SearchBudget {requests:number;paidRequests:number;maxRequests:number;maxPaid:number;attempts:number;maxAttempts:number;states:Map<string,ProviderState>}
export function makeBudget(mode:ResearchMode,paidLimit:number):SearchBudget{
  // maxAttempts is a runaway safety net over real transport calls, not an
  // allocation: the concurrent wave may spend min(queries,3)×7 providers×2
  // retries (≤42 attempts) per search and runResearch performs two searches,
  // so the cap is sized with margin and must never block a live fallback.
  return {requests:0,paidRequests:0,maxRequests:MODE_LIMITS[mode].requests,maxPaid:Number.isFinite(paidLimit)?Math.max(0,Math.min(Math.floor(paidLimit),12)):0,attempts:0,maxAttempts:MODE_LIMITS[mode].requests*8,states:new Map()};
}
/** Reserve before yielding to the transport. Failed paid attempts also count. */
export function reservePaidRequest(provider:string,budget:SearchBudget):boolean{
  if(!SEARCH_PROVIDER_CAPABILITIES[provider]?.paid)return true;
  if(budget.paidRequests>=budget.maxPaid)return false;
  budget.paidRequests++;
  return true;
}

/** Separate results and cooldowns for different connections without storing credentials in cache keys. */
export async function searchConnectionId(settings:AppSettings):Promise<string>{
  const {searxng,tavily,brave,serper}=settings.apiKeys;
  const custom=settings.customSearch?.enabled?settings.customSearch:undefined;
  if(!custom&&!tavily&&!brave&&!serper&&(!searxng||searxng===DEFAULT_SEARXNG_URL||searxng==='http://localhost:6080'))return 'local-default';
  if(!crypto.subtle)return crypto.randomUUID(); // Never reuse another connection's results.
  const config=JSON.stringify({searxng,tavily,brave,serper,custom});
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(config));
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}
export function configuredProviders(settings:AppSettings,kind:SearchKind):string[]{
  const available=[...(settings.customSearch?.enabled&&kind==='web'?['custom']:[]),'searxng',...(kind==='web'?['purili']:[]),...['tavily','brave','serper'].filter(name=>settings.apiKeys[name]&&(kind==='web'||name!=='tavily')),...(kind==='web'?['duckduckgo']:[])];
  return settings.searchProvider!=='auto'&&available.includes(settings.searchProvider)?[settings.searchProvider,...available.filter(name=>name!==settings.searchProvider)]:available;
}
function ddgResults(html:string):Row[]{
  type Node={tagName?:string;attrs?:{name:string;value:string}[];childNodes?:Node[];value?:string};
  const root=parse(html) as unknown as Node;const found:Row[]=[];
  const text=(node:Node):string=>node.value||(node.childNodes||[]).map(text).join(' ');
  const walk=(node:Node)=>{if(node.tagName==='a'&&node.attrs?.some(attr=>attr.name==='class'&&attr.value.split(' ').includes('result__a'))){const href=node.attrs.find(attr=>attr.name==='href')?.value||'';try{const link=new URL(href,'https://html.duckduckgo.com');found.push({url:link.searchParams.get('uddg')||link.href,title:text(node),content:text(node)});}catch{}}for(const child of node.childNodes||[])walk(child);};walk(root);return found;
}
async function providerQuery(provider:string,query:string,kind:SearchKind,settings:AppSettings,signal:AbortSignal,newsDays:number|undefined,engineFailures:(message:string)=>void):Promise<Row[]>{
  if(provider==='custom')return rows(await runHttpTool(settings.customSearch!,query,signal));
  let url:string;let options:RequestInit={};const key=settings.apiKeys[provider];
  if(provider==='searxng'){
    return searchSearxng(settings.apiKeys.searxng||DEFAULT_SEARXNG_URL, query, {
      categories:kind==='web'?newsDays?'news':'general':kind==='image'?'images':'videos',
      ...(newsDays&&newsDays<=366?{time_range:newsDays<=1?'day':newsDays<=31?'month':'year'}:{}),
    }, signal, engineFailures);
  }else if(provider==='purili')url='https://puri.li/api/search?'+new URLSearchParams({q:query});
  else if(provider==='duckduckgo')url='https://html.duckduckgo.com/html/?'+new URLSearchParams({q:query,kp:'1'});
  else if(provider==='brave'){url=`https://api.search.brave.com/res/v1/${kind==='web'?'web':kind==='image'?'images':'videos'}/search?`+new URLSearchParams({q:query,count:'20',safesearch:'strict'});options={headers:{'X-Subscription-Token':key}};}
  else if(provider==='serper'){url=`https://google.serper.dev/${kind==='web'?'search':kind==='image'?'images':'videos'}`;options={method:'POST',headers:{'Content-Type':'application/json','X-API-KEY':key},body:JSON.stringify({q:query,num:20})};}
  else if(provider==='tavily'){url='https://api.tavily.com/search';options={method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:JSON.stringify({query,max_results:20,search_depth:'basic'})};}
  else throw new Error('Провайдер не поддерживает этот вид поиска');
  const response=await request(url,{...options,signal});if(!response.ok)throw new Error(`HTTP ${response.status}`);
  const body=await readSearchText(response);signal.throwIfAborted();if(provider==='duckduckgo')return ddgResults(body);
  let data:Row;try{data=JSON.parse(body);}catch{throw new Error('Некорректный JSON провайдера');}
  if(provider==='brave')return rows(kind==='web'?data.web?.results:data.results);
  if(provider==='serper')return rows(kind==='web'?data.organic:kind==='image'?data.images:data.videos);
  return rows(data.results);
}
async function queryProvider(provider:string,query:string,kind:SearchKind,settings:AppSettings,mode:ResearchMode,budget:SearchBudget,parent:AbortSignal,newsDays?:number):Promise<Row[]>{
  parent.throwIfAborted();const paid=SEARCH_PROVIDER_CAPABILITIES[provider]?.paid;
  const connection=paid||provider==='custom'||provider==='searxng'?await searchConnectionId(settings):'';
  parent.throwIfAborted();
  const healthKey=provider+':'+kind+':'+connection;
  const cachedKey=healthKey+':'+(newsDays||'general')+':'+query;const cached=cache.get(cachedKey);
  if(cached&&cached.until>Date.now()){budget.states.set(provider,cached.status);return cached.items;}
  const health=cooldown.get(healthKey);if(health&&health.until>Date.now()){budget.states.set(provider,health.status);return [];}
  let attempts=0;
  // Charge one budget request per provider query and refund it when the visit
  // fails outright: a failing front of the chain must not drain the shared
  // budget before the reserve providers run. Paid attempts are never refunded.
  if(budget.requests>=budget.maxRequests||budget.attempts>=budget.maxAttempts||!reservePaidRequest(provider,budget))return [];
  budget.requests++;let charged=!paid;
  while(attempts++<(paid?1:2)){
    // Real transport calls are counted separately and never refunded; the cap
    // only guards against runaway traffic and never blocks a live fallback.
    if(budget.attempts>=budget.maxAttempts)break;
    budget.attempts++;
    const deadline=AbortSignal.timeout(mode==='fast'?4500:7500);const signal=AbortSignal.any([parent,deadline]);
    try{
      // Reject at the deadline even if an injected transport ignores AbortSignal.
      let cancel:()=>void=()=>{};
      const aborted=new Promise<never>((_,reject)=>{cancel=()=>reject(signal.reason);signal.addEventListener('abort',cancel,{once:true});});
      let items:Row[],message:string|undefined;
      try{items=await Promise.race([providerQuery(provider,query,kind,settings,signal,newsDays,value=>message=value),aborted]);}
      finally{signal.removeEventListener('abort',cancel);}
      const status:ProviderState={provider,status:items.length?message?'partial':'available':'empty',message};
      const previous=budget.states.get(provider);
      if(previous?.status!=='partial'&&(items.length||previous?.status!=='available'))budget.states.set(provider,status);
      if(items.length){const ttl=/сегодня|новост|current|latest|2026|2027/i.test(query)?180000:1800000;cache.set(cachedKey,{until:Date.now()+ttl,items,status});if(cache.size>150)cache.delete(cache.keys().next().value!);}return items;
    }catch(error){
      parent.throwIfAborted();const message=String(error);const status:ProviderState={provider,status:/429/.test(message)?'rate_limited':/Timeout|timeout|врем/i.test(message)?'timeout':/401|403/.test(message)?'unavailable':'network_error',message:/HTTP \d+/.exec(message)?.[0]||'Сервис не ответил'};
      budget.states.set(provider,status);
      if(status.status==='rate_limited'||status.status==='unavailable'||attempts>=2){
        if(charged){budget.requests--;charged=false;}
        cooldown.set(healthKey,{until:Date.now()+30000,status});return [];
      }
    }
  }
  if(charged){budget.requests--;charged=false;}
  return [];
}
function sourceRows(items:Row[],provider:string):Partial<ResearchSource>[] {
  return items.map(item=>({url:str(item.url)||str(item.link),title:plain(item.title),snippet:plain(item.content||item.description||item.snippet).slice(0,2000),publishedAt:str(item.publishedDate)||str(item.published_date)||str(item.date)||undefined,updatedAt:str(item.updated_at)||undefined,dateSource:'provider',dateConfidence:'low',provider,readStatus:'snippet'}));
}
export async function searchWeb(plan:SearchPlan,settings:AppSettings,mode:ResearchMode,limit:number,budget:SearchBudget,signal:AbortSignal):Promise<ResearchSource[]>{
  const providers=configuredProviders(settings,'web');let results:Partial<ResearchSource>[]=[];
  const documentation:Record<string,{url:string;title:string}>={Ollama:{url:'https://docs.ollama.com/api/introduction',title:'Ollama API introduction'},'llama.cpp':{url:'https://github.com/ggml-org/llama.cpp',title:'llama.cpp official documentation'},'LM Studio':{url:'https://lmstudio.ai/docs/app',title:'LM Studio official documentation'}};
  const focused:Record<string,{url:string;title:string}[]>={
    Ollama:[{url:'https://docs.ollama.com/capabilities/tool-calling',title:'Ollama Tool calling / Function Calling'},{url:'https://docs.ollama.com/api/introduction',title:'Ollama HTTP API introduction'}],
    'LM Studio':[{url:'https://lmstudio.ai/docs/developer/openai-compat/tools',title:'LM Studio Tool Use / Function Calling HTTP API'}],
    'llama.cpp':[{url:'https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md',title:'llama.cpp HTTP server API'},{url:'https://github.com/ggml-org/llama.cpp/blob/master/docs/function-calling.md',title:'llama.cpp Function Calling'}],
  };
  const technical=/function.?call|tool.?call|вызов.{0,15}функц/iu.test(plan.intent);
  const seeds:Partial<ResearchSource>[]=(plan.kind==='comparison'||technical&&/документац|documentation/iu.test(plan.intent))?plan.entities.flatMap(entity=>(technical?focused[entity]||[]:documentation[entity]?[documentation[entity]]:[]).map(source=>({...source,snippet:'Адрес первичной документации. Страница ещё не прочитана; сведения проверяются чтением.',provider:'official documentation',readStatus:'snippet' as const}))):[];
  const queries=plan.queries.map(publicSearchText).filter(query=>queryRelevant(query,plan.intent));
  if(plan.task?.subject){
    // Give every direction a chance on the primary provider before one empty
    // query spends the shared budget on all fallback providers.
    const collected:Partial<ResearchSource>[]=[];
    for(const provider of providers){
      const batches=await pool(queries,3,async query=>{
        const items=await queryProvider(provider,query,'web',settings,mode,budget,signal,plan.freshnessDays);
        return rankSources(sourceRows(items,provider),plan,limit,true);
      },signal);collected.push(...batches.flat());
      if(mode!=='deep'&&rankSources(collected,plan,limit,true).length>=Math.min(4,limit)||budget.requests>=budget.maxRequests)break;
    }
    for(const provider of ['tavily','brave','serper'])if(!settings.apiKeys[provider])budget.states.set(provider,{provider,status:'not_configured'});
    return rankSources(collected,plan,limit,true);
  }
  const batches=await pool(queries,3,async query=>{
    const collected:Partial<ResearchSource>[]=[];
    for(const provider of providers){
      const days=plan.kind==='news'?Math.max(plan.freshnessDays||14,plan.timeRange?.start?Math.ceil((Date.now()-Date.parse(plan.timeRange.start))/86400000):0):undefined;
      signal.throwIfAborted();const items=await queryProvider(provider,query,'web',settings,mode,budget,signal,days);const relevant=rankSources(sourceRows(items,provider),plan,limit,true);
      collected.push(...relevant);
      if(relevant.length>=Math.min(4,limit)&&mode!=='deep')break;
      if(collected.length>=Math.min(limit,12)||budget.requests>=budget.maxRequests)break;
    }
    return collected;
  },signal);results=batches.flat();
  for(const provider of ['tavily','brave','serper'])if(!settings.apiKeys[provider])budget.states.set(provider,{provider,status:'not_configured'});
  return rankSources([...seeds,...results],plan,limit,true);
}
function mediaRows(items:Row[],provider:string,kind:'image'|'video',plan:SearchPlan,entity?:string):MediaItem[]{
  return items.flatMap(item=>{
    const page=canonicalPublic(str(item.url)||str(item.link)||str(item.source));const media=publicUrl(str(item.img_src)||str(item.imageUrl)||str(item.properties?.url)||str(item.original?.src)||'');
    if(!page||kind==='image'&&!media)return [];
    const title=plain(item.title||item.description);const text=title+' '+page+' '+plain(item.content||item.description);
    if(!queryRelevant(text.slice(0,500),plan.intent)&&!plan.entities.some(entity=>text.toLowerCase().includes(entity.toLowerCase())))return [];
    if(entity&&!text.toLowerCase().includes(entity.toLowerCase()))return [];
    const thumbnail=publicUrl(str(item.thumbnail_src)||str(item.thumbnail?.src)||str(item.thumbnail)||str(item.thumbnailUrl)||'')||undefined;
    return [{id:crypto.randomUUID(),kind,title:title||new URL(page).hostname,url:kind==='image'?media!:page,sourceUrl:page,thumbnail:thumbnail||(kind==='image'?media!:undefined),author:plain(item.author||item.uploader||item.video?.creator)||undefined,license:plain(item.license)||undefined,publishedAt:str(item.publishedDate)||str(item.date)||undefined,duration:str(item.duration)||str(item.video?.duration)||undefined,provider,entity}];
  });
}
export async function searchMedia(plan:SearchPlan,kind:'image'|'video',settings:AppSettings,mode:ResearchMode,budget:SearchBudget,signal:AbortSignal):Promise<MediaItem[]>{
  const results:MediaItem[]=[];const entities=kind==='image'?plan.mediaEntities?.slice(0,mode==='deep'?20:6):undefined;
  const queries=entities?.length?entities.map(entity=>({query:`${entity} manhwa`,entity})):plan.queries.slice(0,mode==='deep'?3:2).map(query=>({query,entity:undefined}));
  for(const {query,entity} of queries){
    for(const provider of configuredProviders(settings,kind)){
      signal.throwIfAborted();const items=await queryProvider(provider,query+(kind==='image'?' cover image':' official trailer video'),kind,settings,mode,budget,signal);results.push(...mediaRows(items,provider,kind,plan,entity).slice(0,entity?1:6));if(results.length>=6&&!entities?.length||entity&&results.some(item=>item.entity===entity))break;
    }
    if(results.length>=(entities?.length||8)||budget.requests>=budget.maxRequests)break;
  }
  return [...new Map(results.map(item=>[item.url,item])).values()].slice(0,mode==='deep'?20:10);
}
export function resetSearchCaches():void{cache.clear();cooldown.clear();}
