import {isSafeSource,searchVersions} from '../search-policy';
import {publicUrl} from './public-network';
import {queryRelevant,topicFocusMatches} from './planner';
import type {ResearchSource,SearchPlan} from './types';
import {semanticAnchors} from './planner';
import {dateInRange} from '../time-context';
import {matchTarget} from '../entity-target';
export const primaryHost=(host:string)=>/(?:^|\.)(?:ollama\.com|llama\.cpp|github\.com|lmstudio\.ai|webtoons\.com|tapas\.io|tappytoon\.com|kakaopage\.com|page\.kakao\.com|naver\.com|ridibooks\.com|hoyoverse\.com|hoyolab\.com|genshin\.hoyoverse\.com|python\.org|tauri\.app|react\.dev|mozilla\.org|nasa\.gov|openai\.com)$/i.test(host);
export function primarySource(url:string):boolean{try{const parsed=new URL(url),host=parsed.hostname;if(host==='raw.githubusercontent.com')return /^\/(?:ollama\/ollama|ggml-org\/llama\.cpp|lmstudio-ai\/)/.test(parsed.pathname);return primaryHost(host)&&!/(?:^|\.)hoyolab\.com$/.test(host)&&(host!=='github.com'||/^\/(?:ollama\/ollama|ggml-org\/llama\.cpp|lmstudio-ai\/)/.test(parsed.pathname)&&!parsed.pathname.includes('/issues/'));}catch{return false;}}
export function canonicalPublic(value:string):string|null{
  const safe=publicUrl(value);if(!safe)return null;const url=new URL(safe);url.hash='';for(const key of [...url.searchParams.keys()])if(/^(?:utm_|fbclid$|gclid$)/i.test(key))url.searchParams.delete(key);url.pathname=url.pathname.replace(/\/+$/,'')||'/';url.searchParams.sort();return url.href;
}
export function rankSources(rows:Partial<ResearchSource>[],plan:SearchPlan,limit:number,allowNewsCollections=false):ResearchSource[]{
  const found=new Map<string,ResearchSource>();
  const tokens=semanticAnchors(plan.intent);
  for(const row of rows){
    const url=canonicalPublic(row.url||'');if(!url)continue;
    const source={...row,url,title:row.title||new URL(url).hostname,snippet:row.snippet||''};if(!isSafeSource(source))continue;
    if(plan.task?.subject&&matchTarget(plan.task.subject,source).status!=='matched')continue;
    if(plan.kind==='ranking'&&plan.entities.includes('Korean manhwa')&&/releases|релиз|календарь|book releases|аниме.{0,15}манга.{0,15}манхв/i.test(source.title)&&!/popular|ranking|популяр|рейтинг/i.test(source.title))continue;
    let decoded=url;try{decoded=decodeURI(url);}catch{}
    const evidence=`${source.title} ${source.snippet} ${decoded.replaceAll('/',' ')}`;
    if(!topicFocusMatches(evidence,plan.intent))continue;
    const entities=plan.entities;const topicMatched=queryRelevant(evidence.slice(0,500),plan.intent,true)||plan.kind!=='guide'&&entities.some(entity=>evidence.toLowerCase().includes(entity.toLowerCase()));
    if(entities.length&&!topicMatched)continue;
    if(entities.includes('Korean manhwa')&&/genshin|honkai|hoyoverse|геншин|хонкай/i.test(source.title))continue;
    if(!entities.length&&tokens.length&&!tokens.some(word=>evidence.toLowerCase().includes(/[а-яё]/i.test(word)&&word.length>5?word.slice(0,-2):word)))continue;
    const versions=searchVersions(plan.intent);if(versions.some(version=>!searchVersions(evidence).some(value=>value===version||value.startsWith(version+'.'))))continue;
    const published=row.publishedAt?Date.parse(row.publishedAt):NaN;
    // For news with a local interval, its boundaries already include the UTC offset and DST.
    const localPeriod=plan.kind==='news'?plan.timeRange:undefined;
    if(!localPeriod&&plan.asOf&&Number.isFinite(published)&&published>Date.parse(plan.asOf+'T23:59:59Z'))continue;
    if(plan.kind==='news'){
      if(row.collection&&!allowNewsCollections)continue;
      const path=new URL(url).pathname.replace(/\/+$/,'');
      if(!allowNewsCollections&&(!path||/^\/(?:en|ru|news|blog|press|articles|category|topics?|tags?)(?:\/(?:news|blog))?$/i.test(path)||/^\/(?:tag|tags|topic|topics|category|categories)\//i.test(path)||/\/(?:itogi\/(?:nedelya|den|mesyats)|weekly|latest-news)$/i.test(path)))continue;
      const reference=plan.asOf?Date.parse(plan.asOf+'T23:59:59Z'):Date.now();
      if(!localPeriod&&Number.isFinite(published)&&(reference-published)>(plan.freshnessDays||14)*86400000)continue;
      if(plan.timeRange&&Number.isFinite(published)&&!dateInRange(row.publishedAt,plan.timeRange))continue;
      if(plan.timeRange&&row.eventDate&&!dateInRange(row.eventDate,plan.timeRange))continue;
      // After reading, undated pages cannot substantiate a fresh news item.
      if(row.readStatus==='read'&&!Number.isFinite(published))continue;
      if(row.readStatus==='read'&&row.dateConfidence==='unknown')continue;
    }
    const primary=primarySource(url);const title=source.title.toLowerCase();
    if(/casino|казино|free money|купить аккаунт|download crack|торрент скачать|buy followers/i.test(evidence))continue;
    const matches=tokens.filter(word=>evidence.toLowerCase().includes(word)).length;
    const age=(plan.asOf?Date.parse(plan.asOf+'T23:59:59Z'):Date.now())-published;const dateStatus=!Number.isFinite(published)?'unknown':!localPeriod&&age>(plan.freshnessDays||730)*86400000?'older':'matching';
    const documentation=primary&&/документац|documentation/iu.test(plan.intent)&&/\/\/docs\.|\/docs(?:\/|$)|\/tools\/server\//i.test(url);
    const practical=plan.kind==='guide'&&plan.task?.subject&&/build|guide|гайд|билд|сборк/iu.test(source.title)?12:0;
    const score=matches+tokens.filter(word=>title.includes(word)).length*2+(primary?5:0)+(documentation?4:0)+practical+(dateStatus==='matching'?2:0)-(dateStatus==='older'&&plan.kind==='ranking'?5:0);
    const normalized:ResearchSource={...source,id:0,score,quality:primary?'primary':'secondary',retrievedAt:row.retrievedAt||new Date().toISOString(),dateStatus};
    if(!found.has(url)||found.get(url)!.score<score)found.set(url,normalized);
  }
  let sorted=[...found.values()].sort((a,b)=>b.score-a.score);
  if(plan.kind==='comparison'&&plan.entities.length>1){
    const prioritized:ResearchSource[]=[];const used=new Set<string>();
    for(let round=0;round<3;round++)for(const entity of plan.entities){const entityKey=entity.toLowerCase().replace(/\s+/g,'');const candidates=sorted.filter(source=>(source.title+' '+source.url+' '+source.snippet).toLowerCase().replace(/\s+/g,'').includes(entityKey)&&!used.has(source.url)).sort((a,b)=>Number(b.quality==='primary')-Number(a.quality==='primary'));
      const next=candidates[0];if(next){used.add(next.url);prioritized.push(next);}}
    sorted=[...prioritized,...sorted.filter(source=>!used.has(source.url))];
  }
  const counts=new Map<string,number>();
  return sorted.filter(source=>{const host=new URL(source.url).hostname;const count=counts.get(host)||0;counts.set(host,count+1);return count<Math.max(3,Math.ceil(limit/5));}).slice(0,limit).map((source,index)=>({...source,id:index+1}));
}
