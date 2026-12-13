import {streamChat,type ChatMessage,type StreamParams} from '../providers/openai-compatible';
import {cleanSearchIntent,searchVersions} from '../search-policy';
import {MODE_LIMITS,type ResearchMode,type SearchPlan} from './types';
import {contextualWebIntent,webForbidden,topiclessResearchRequest} from '../web-intent';
import {analyzeIntent,entityNames,publicSearchText,type TaskIntent} from '../intent';
import {systemTime,calendarAdd,type SystemTime} from '../time-context';
import {containsName,extractTarget} from '../entity-target';

const TOPICS=[
  {name:'Artificial intelligence',pattern:/(?:^|[^\p{L}])(?:ии|ai)(?=$|[^\p{L}])|искусственн.{0,8}интеллект|artificial intelligence/iu,query:/(?:^|[^\p{L}])(?:ии|ai)(?=$|[^\p{L}])|искусственн.{0,8}интеллект|artificial intelligence/iu},
  {name:'Korean manhwa',pattern:/манхв|manhwa|korean webtoon|корейск.{0,15}вебтун/i,query:/манхв|manhwa|webtoon/i},
  {name:'Genshin Impact',pattern:/генш[ие]н|genshin/i,query:/генш[ие]н|genshin/i},
  {name:'Honkai Star Rail',pattern:/honkai|хонкай|star rail|\bhsr\b|хср/i,query:/honkai|хонкай|star rail|\bhsr\b|хср/i},
  {name:'Ollama',pattern:/ollama|оллама/i,query:/ollama|оллама/i},
  {name:'llama.cpp',pattern:/llama\.cpp/i,query:/llama\.cpp/i},
  {name:'LM Studio',pattern:/lm\s*studio/i,query:/lm\s*studio/i},
  {name:'Minecraft',pattern:/minecraft|майнкрафт/i,query:/minecraft|майнкрафт/i},
];
const words=(value:string)=>(value.toLowerCase().match(/[\p{L}\d]{4,}/gu)||[]).filter(word=>!['найди','покажи','ноября','года','самые','информация','информацию','сравни','популярные','популярных','источниками','описаниями'].includes(word));
export function topicEntities(question:string):string[]{const found=TOPICS.filter(topic=>topic.pattern.test(question)).map(topic=>topic.name);if(/флинс|flins/i.test(question))found.push('Flins');return [...new Set([...found,...entityNames(question).map(e=>e.name)])];}
const FILLER=new Set(('найди найдика поищи искать ищи найди найти информация информацию информации актуальные актуальных актуальную актуальный свежие свежих более свежий последние последнюю последние неделю недели сегодня вчера эту этой сейчас помоги помогите пожалуйста привет расскажи проверь сравни подробное подробно кратко сделай варианты данные источники источниками искать поиск новости новостей news latest current recent information find search please help build guide best updated official documentation this week last the and for with from about after before ноября ноябрь года дней нужные нужную нужны нет уточнение').split(' '));
export function searchTerms(value:string):string{
  return publicSearchText(value)
    .replace(/(?:используй(?:те)?|выполни(?:те)?|use|perform)\s+(?:веб[- ]?поиск|поиск\s+в\s+интернете|web search|internet search)/giu,' ')
    .replace(/(?:проверь(?:те)?\s+даты\s+публикаци[йи]|укажи(?:те)?\s+источники|приложи\s+ссылки|со\s+ссылками\s+на\s+источники|с\s+источниками|cite\s+(?:your\s+)?sources)/giu,' ')
    .replace(/(?:ответь|напиши|изложи|расскажи|объясни)(?:\s+мне)?\s+(?:подробно|кратко|по-русски|в\s+виде\s+таблицы)/giu,' ')
    .replace(/(?:информацию\s+по|можешь\s+найти|можешь\s+поискать)/giu,' ')
    .replace(/\s+/g,' ').replace(/^[\s,;.!?]+|[\s,;.!?]+$/g,'').trim();
}
export function semanticAnchors(value:string):string[]{return [...new Set((searchTerms(value).toLowerCase().match(/[\p{L}\d_.-]{3,}/gu)||[]).filter(w=>!FILLER.has(w)&&!/^\d+$/.test(w)&&!/^20\d{2}-/.test(w)))];}
export function topicFocusMatches(value:string,question:string):boolean{
  const groups=[{ask:/баннер|молитв|banners?|wishes/iu,terms:/баннер|молитв|banners?|wishes/iu},{ask:/расписан|schedule/iu,terms:/расписан|schedule|баннер|banner|дата|dates?/iu},
    {ask:/арбитр\w*.{0,20}аномал|аномал\w*.{0,20}арбитр/iu,terms:/арбитр\w*.{0,35}аномал|аномал\w*.{0,35}арбитр|anomaly.{0,35}arbitration|arbitration.{0,35}anomaly/iu}];
  return groups.filter(group=>group.ask.test(question)).every(group=>group.terms.test(value));
}
export function queryRelevant(query:string,question:string,source=false):boolean {
  if(!query.trim()||query.length>500)return false;
  if(!source&&topiclessResearchRequest(query))return false;
  question=question.split(/;\s*(?:уточнение:\s*)?/u).filter(part=>!topiclessResearchRequest(part)).join('; ');
  if(!source&&/я\s+имею\s+в\s+виду|уточнение:|(?:найди|поищи)\s+более\s+свеж/iu.test(query))return false;
  const subject=extractTarget(question,undefined,entityNames(question));
  if(subject&&!containsName(query,subject.aliases))return false;
  if(!source&&/(?:^|[\s;,])(?:привет|помоги|нет,?\s+поищи|поищи более свежие|проверь ещ[её] раз)(?:[\s,.!?]|$)/iu.test(query))return false;
  const specific=entityNames(question).filter(e=>e.domain);
  if(specific.length&&!specific.some(e=>[e.name,...e.aliases].some(name=>query.toLocaleLowerCase().includes(name.toLocaleLowerCase().replace(/[яиюе]$/u,'')))))return false;
  const years:string[]=question.match(/\b20\d{2}\b/g)||[];const queryYears:string[]=query.match(/\b20\d{2}\b/g)||[];
  if(years.length&&queryYears.length&&!queryYears.some(year=>years.includes(year)))return false;
  if(!source&&!years.length&&queryYears.length&&!/\b(?:after|before):/iu.test(query)&&queryYears.some(y=>y!==String(new Date().getFullYear())))return false;
  const wanted=TOPICS.filter(topic=>topic.pattern.test(question));
  if(wanted.some(topic=>topic.name==='Korean manhwa')&&/genshin|honkai|hoyoverse|геншин|хонкай|star rail/i.test(query))return false;
  if(wanted.length&&!wanted.some(topic=>topic.name==='Artificial intelligence')&&TOPICS.some(topic=>topic.name!=='Artificial intelligence'&&!wanted.includes(topic)&&topic.pattern.test(query)))return false;
  if(wanted.length&&!wanted.some(topic=>topic.query.test(query)))return false;
  if(!wanted.length&&!subject){const anchors=semanticAnchors(question);if(!anchors.length||!anchors.some(word=>query.toLowerCase().includes(/[а-яё]/i.test(word)&&word.length>5?word.slice(0,-2):word)))return false;}
  const versions=searchVersions(question);return versions.every(version=>query.includes(version))||wanted.length>1&&versions.length===0;
}
function dateIntent(question:string):string|undefined{
  const iso=question.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);if(iso)return iso[0];
  const dotted=question.match(/\b(\d{1,2})\.(\d{1,2})\.(20\d{2})\b/);if(dotted)return `${dotted[3]}-${dotted[2].padStart(2,'0')}-${dotted[1].padStart(2,'0')}`;
  const months=['январ','феврал','март','апрел','ма[йя]','июн','июл','август','сентябр','октябр','ноябр','декабр'];
  const year=question.match(/\b20\d{2}\b/)?.[0];if(!year)return;
  const month=months.findIndex(name=>new RegExp(name,'i').test(question));if(month<0)return `${year}-12-31`;
  const day=question.match(new RegExp('(\\d{1,2})\\s+'+months[month],'i'))?.[1]||'28';
  return `${year}-${String(month+1).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
}
export function fallbackPlan(question:string,history:ChatMessage[]=[],mode:ResearchMode='smart',clock:SystemTime=systemTime(),normalized?:TaskIntent):SearchPlan{
  const task=normalized||analyzeIntent(question,history,undefined,{clock});
  const explicitEntities=topicEntities(question);let intent=publicSearchText(task.question);
  if(task.noWeb)return {question,intent:'',entities:[],queries:[],subquestions:[],kind:'facts',images:false,videos:false,languages:['ru'],task};
  if(!explicitEntities.length&&/^(?:а\s|ещ[её]|теперь|подробнее|а что|и на |сравни их|добавь|покажи (?:их|официальные))/i.test(intent)){
    const previous=[...history].reverse().find(message=>message.role==='user');if(previous&&typeof previous.content==='string')intent=previous.content.slice(0,1200)+'; уточнение: '+intent;
  }
  const entities=task.subject?[...new Set([task.subject.domain,task.subject.name].filter((n):n is string=>!!n))]:topicEntities(intent);const year=intent.match(/\b20\d{2}\b/)?.[0]||clock.date.slice(0,4);
  const news=/новост|что нового|последни.{0,12}событи|latest news|recent announcements/iu.test(intent);
  const asOf=news&&task.time?task.time.endDate:dateIntent(intent)||(news?clock.date:undefined);const month=asOf?new Date(asOf+'T12:00:00Z').toLocaleString('en-US',{month:'long',timeZone:'UTC'}):'';
  const freshnessDays=news&&task.time?.start?Math.max(1,Math.ceil((Date.parse(task.time.end)-Date.parse(task.time.start))/86400000)):news?14:undefined;
  // Do not send a conversational sentence as a fallback query. Search engines
  // work better with the subject and requested facts than greetings, hedges,
  // and narration such as "recently there was an update".
  const queryTopic=intent.split(/;\s*(?:уточнение:\s*)?/u).filter(part=>!topiclessResearchRequest(part)).map(searchTerms)
    .join(' ').replace(/\b(?:пожалуйста|можешь|можете|мне|нам|сейчас|недавно|вышло|вышла|вышел|обновление|обновилась|обновился|теперь|по|информацию|информация|информации|подробно|перед\s+ответом)\b/giu,' ')
    .replace(/\s+/g,' ').replace(/^[\s,;.!?]+|[\s,;.!?]+$/g,'').trim();
  const stamp=[month,year].filter(Boolean).join(' ');let queries=[queryTopic.replace(/^(?:пожалуйста[,\s]+)?(?:найди|поищи|покажи|расскажи|проверь)(?:\s+в\s+интернете)?[,\s:]+/iu,'').slice(0,400)];
  const ranking=/популяр|рейтинг|top\b|ranking|лучши/i.test(intent);const comparison=/сравни|сравнен|compare|versus|\bvs\b/i.test(intent);
  if(task.exploratory){
    const topic=(searchTerms(queryTopic)||searchTerms(intent)).replace(/^(?:найди|поищи|ищи|расскажи|find|search|tell\s+me)\s+/iu,'').trim();
    queries=/[а-яё]/iu.test(intent)?[`${topic} кто или что это`,`${topic} обзор основные сведения`]:[`${topic} overview identity`,`${topic} background introduction`];
  }
  if(entities.includes('Korean manhwa'))queries=[`most popular Korean manhwa ${stamp}`,`top Korean webtoons ${year} popularity rankings`,`best ongoing manhwa ${stamp}`,`популярные манхвы ${asOf||year} рейтинг`,`Korean manhwa readership ranking ${year}`];
  else if(entities.includes('Genshin Impact')){const topic=searchTerms(queryTopic).replace(/генш[ие]н[а-яё]*/gi,'Genshin Impact');queries=/баннер|молитв|banner|wish/iu.test(topic)?[`Genshin Impact current banners schedule ${asOf||clock.date}`,`Genshin Impact баннеры расписание ${asOf||clock.date}`,`${topic} site:hoyoverse.com`,`${topic} site:hoyolab.com`]:[topic,`${topic} official information`,`${topic} sources`];}
  else if(comparison&&entities.length>1)queries=[...entities.map(entity=>`${entity} official documentation ${/function.?call|tool.?call|вызов.{0,20}функц/iu.test(intent)?'function calling HTTP API':'features API limitations'} ${entity==='Ollama'?'site:docs.ollama.com':entity==='llama.cpp'?'site:github.com/ggml-org/llama.cpp':entity==='LM Studio'?'site:lmstudio.ai/docs':''}`),`${entities.join(' vs ')} feature comparison`,intent];
  if(task.goal==='guide'){
    const CHAR_DOMAIN:[RegExp,string,string][]=[
      [/ахерон|acheron/iu,'Acheron','Honkai Star Rail'],
      [/аха|aha/iu,'Aha','Honkai Star Rail'],
      [/флинс|flins/iu,'Flins','Genshin Impact'],
      [/скирк|skirk/iu,'Skirk','Genshin Impact'],
      [/цзин\s*юань|jing\s*yuan/iu,'Jing Yuan','Honkai Star Rail'],
      [/дань\s*хэн|dan\s*heng/iu,'Dan Heng','Honkai Star Rail'],
      [/серебряный\s*волк|silver\s*wolf/iu,'Silver Wolf','Honkai Star Rail'],
    ];
    const hit=CHAR_DOMAIN.find(([re])=>re.test(intent));
    if(hit&&!task.subject){if(!entities.includes(hit[2]))entities.push(hit[2]);intent=intent+' '+hit[2];}
    const anchorNames=semanticAnchors(intent).filter(w=>w.length>3).slice(0,6).join(' ');
    const names=task.entities.length?task.entities.map(e=>e.name).join(' '):hit?hit[1]:anchorNames;
    const domain=task.entities.find(e=>e.domain)?.domain||hit?.[2];
    const game=!!domain||task.entities.some(e=>/Honkai|Genshin|Minecraft/.test(e.name));
    const gear=domain==='Honkai Star Rail'?'light cones relics':domain==='Genshin Impact'?'weapons artifacts':'gear equipment';
    const ruGear=domain==='Honkai Star Rail'?'световые конусы реликвии':domain==='Genshin Impact'?'оружие артефакты':'снаряжение';
    const ruName=hit?(intent.match(hit[0])?.[0]||names):names;
    queries=game?[
      `${names} ${domain||''} build guide stat priorities`,
      `${names} best ${gear}`,
      `${names} teams rotation guide`,
      `${ruName} ${domain||''} сборка команды F2P ${ruGear}`,
      `${names} updated build current patch ${year}`,
    ]:[`${names} guide requirements`,`${names} configuration alternatives`,`${names} verification`];
  }
  if(task.subject&&!task.exploratory){const s=task.subject,latin=s.aliases.filter(n=>/^[A-Za-z][A-Za-z .'-]+$/.test(n)).sort((a,b)=>a.length-b.length)[0]||s.name,ru=s.aliases.find(n=>/[а-яё]/iu.test(n))||s.name;
    const gear=s.domain==='Honkai Star Rail'?'light cones relics':s.domain==='Genshin Impact'?'weapons artifacts':'equipment requirements';const ruGear=s.domain==='Honkai Star Rail'?'световые конусы реликвии':s.domain==='Genshin Impact'?'оружие артефакты':'снаряжение';
    queries=task.goal==='guide'?[`${latin} ${s.domain||''} build guide`,`${ru} ${s.domain||''} гайд`,`${ru} ${s.domain||''} сборка команды F2P ${ruGear}`,`${latin} ${s.domain||''} ${gear} stats teams rotation`,`${s.name} ${s.domain||''} character identity official`]:[`${s.name} ${s.domain||''} identity official information`,`${ru} ${s.domain||''} кто это официальный персонаж`];}
  const freshnessCorrection=task.followUp&&/(?:устар|неактуальн|это\s+стар|не\s+верно\s+для\s+версии)/iu.test(task.question);
  if(freshnessCorrection){
    const subject=task.subject?.aliases.find(name=>/^[A-Za-z]/u.test(name))||task.subject?.name||entities.join(' ');
    const domain=task.subject?.domain||entities.find(entity=>/Honkai|Genshin/.test(entity))||'';
    const version=searchVersions(task.question).at(-1);
    const current=[subject,domain,version?'version '+version:'latest patch','latest updated guide build'].filter(Boolean).join(' ');
    queries=[`${current} site:prydwen.gg`,`${current} build teams relics`,`${current} recent changes`,`${subject} ${domain} latest character build guide updated`];
  }
  if(entities.includes('Honkai Star Rail')&&/арбитр\w*.{0,20}аномал|аномал\w*.{0,20}арбитр/iu.test(intent)){
    const modeName=intent.match(/арбитр\w*.{0,20}аномал\w*|аномал\w*.{0,20}арбитр\w*/iu)?.[0]||'арбитраж аномалий';
    queries=[`"${modeName}" Honkai Star Rail враги`,`${modeName} HSR боссы противники`,`${modeName} Honkai Star Rail текущая версия`,
      `"Anomaly Arbitration" Honkai Star Rail enemies`, `Honkai Star Rail ${modeName} guide enemies`].map(query=>`${query} ${year}`);
  }
  if(task.subject&&task.time)queries=queries.map(q=>q+(task.time?.startDate?' after:'+task.time.startDate:'')+' before:'+calendarAdd(task.time!.endDate,1));
  if(news){const topic=entities.length?entities.join(' '):semanticAnchors(intent).join(' ');const end=asOf||clock.date;const after=task.time?.startDate||new Date(Date.parse(end+'T23:59:59Z')-(freshnessDays||14)*86400000).toISOString().slice(0,10);const dates=' after:'+after+' before:'+calendarAdd(task.time?.endDate||end,1);queries=[topic+' news announcements '+end+dates,topic+' latest developments '+stamp+dates,topic+' новости '+end+dates];}
  const requestedVersions=searchVersions(intent);
  if(requestedVersions.length)queries=queries.map(query=>requestedVersions.every(version=>query.includes(version))?query:`${query} version ${requestedVersions.join(' ')}`);
  const queryLimit=task.exploratory?Math.min(2,MODE_LIMITS[mode].queries):MODE_LIMITS[mode].queries;
  let searchQueries=distinctQueries(queries.filter(query=>queryRelevant(query,intent)),queryLimit);
  // A strict relevance check must never silently turn a valid research request
  // into zero searches. If generated templates were all filtered out, keep one
  // sanitized query built from the user's actual topic and explicit versions.
  if(!searchQueries.length&&queryTopic){
    const fallback=[queryTopic,...requestedVersions.map(version=>'version '+version)].join(' ').slice(0,450);
    searchQueries=distinctQueries([fallback],queryLimit);
  }
  const requested=intent.match(/\b(\d{1,2})\s+(?:самых\s+|наиболее\s+)?(?:популярн|лучш|манхв|произвед|источник)/i)?.[1];
  return {question,intent,entities,queries:searchQueries,subquestions:task.goal==='guide'?task.aspects:comparison?entities.map(entity=>`Возможности и ограничения ${entity}`):ranking?['Какая метрика популярности использована?','Какие произведения и даты подтверждаются первичными источниками?']:task.aspects,asOf,freshnessDays,requestedCount:requested?Math.min(Number(requested),50):undefined,kind:news?'news':task.goal==='guide'?'guide':comparison?'comparison':ranking?'ranking':'facts',ranking:ranking?/популяр|readership|most popular/i.test(intent)?'popularity':/оценк|rating/i.test(intent)?'rating':'editorial':undefined,images:/изображ|картин|облож|cover|image|манхв|персонаж|флинс|flins/i.test(intent),videos:/видео|трейлер|video|trailer|флинс|flins/i.test(intent),languages:/[а-яё]/i.test(intent)?['ru','en']:['en'],task,timeRange:news||task.subject?task.time:undefined,aliases:Object.fromEntries(task.entities.map(e=>[e.name,e.aliases])),queryIntents:Object.fromEntries(searchQueries.map((q,i)=>[q,task.aspects[i%task.aspects.length]])),sourceTypes:news?['dated primary announcement','independent reporting']:task.goal==='guide'?['official mechanics','specialist guide']:['primary documentation','independent explanation']};
}
export function distinctQueries(queries:string[],limit:number):string[]{
  const kept:string[]=[];const keys:Set<string>[]=[];
  for(const raw of queries){const q=searchTerms(raw).replace(/\s+/g,' ').trim();if(!q||q.length>500)continue;const key=new Set(q.toLowerCase().match(/[\p{L}\d_.-]+/gu)||[]);
    if(keys.some(old=>{const overlap=[...key].filter(w=>old.has(w)).length;return overlap/Math.max(1,new Set([...key,...old]).size)>.85;}))continue;kept.push(q);keys.push(key);if(kept.length>=limit)break;
  }return kept;
}
export async function planSearch(question:string,history:ChatMessage[],mode:ResearchMode,model?:Omit<StreamParams,'messages'>,task?:TaskIntent):Promise<SearchPlan>{
  const plan=fallbackPlan(question,history,mode,task?.clock,task);if(!model||mode==='fast'||!plan.intent||plan.task?.complexity==='simple'||plan.task?.ambiguity||plan.task?.ambiguity)return plan;
  let answer='';
  try{
    const signal=model.signal?AbortSignal.any([model.signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000);
    for await(const chunk of streamChat({...model,signal,simpleTask:true,temperature:0.1,maxOutputTokens:1024,reasoning:model.reasoning?{...model.reasoning,choice:'auto'}:undefined,messages:[
      {role:'system',content:'SEARCH_QUERY_PLAN: Return ONLY JSON {"interpretation":"короткий план задачи без рассуждений","queries":[strings],"subquestions":[strings]}. Самостоятельно пойми намерение по последнему сообщению ВМЕСТЕ с недавним диалогом: найди, на что пользователь отвечает или что исправляет; если говорит, что ответ/источник устарел, сформируй новый поиск по актуальной версии, не копируй старые запросы. Сохраняй тему, язык, точную версию и ограничения. Если тема действительно неоднозначна, укажи это в interpretation и ищи только факты, помогающие различить варианты. Не выдумывай данные и не отвечай на вопрос. Используй системную местную дату для слов «сегодня/сейчас», явные даты пользователя важнее. До 8 запросов; предпочитай первоисточники и свежие профильные источники. Для exploratory=true делай только первичную разведку (не более 2 запросов), а не полный обзор до выбора пользователя. Не раскрывай цепочку рассуждений.'},
      {role:'user',content:JSON.stringify({currentRequest:question,recentConversation:history.filter(message=>message.role==='user'||message.role==='assistant').slice(-6).map(message=>({role:message.role,content:typeof message.content==='string'?publicSearchText(message.content).slice(0,1000):''})),deterministicHints:{intent:plan.intent,entities:plan.entities,aliases:plan.aliases,now:plan.task?.clock?{date:plan.task.clock.date,localTime:plan.task.clock.localTime,timeZone:plan.task.clock.timeZone}:undefined,asOf:plan.asOf,timeRange:plan.timeRange,aspects:plan.subquestions,sourceTypes:plan.sourceTypes,fallbackQueries:plan.queries}})},
    ]})){if(chunk.type==='content')answer+=chunk.text;if(answer.length>14000)throw new Error('План слишком большой');}
    const data=JSON.parse(answer.replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));
    const queries=Array.isArray(data.queries)?data.queries.filter((query:unknown):query is string=>typeof query==='string'&&queryRelevant(query,plan.intent)):[];
    // Deterministic topic-specific queries remain available even if a local model
    // returns irrelevant search suggestions or cannot plan without Thinking.
    // Prefer LLM-generated queries; fallback to deterministic plan only if LLM failed.
    if(queries.length>=(plan.task?.exploratory?1:3)){plan.queries=distinctQueries(queries,plan.task?.exploratory?Math.min(2,MODE_LIMITS[mode].queries):MODE_LIMITS[mode].queries);}
    if(Array.isArray(data.subquestions))plan.subquestions=data.subquestions.filter((value:unknown):value is string=>typeof value==='string'&&value.length<400).slice(0,6);
  }catch{model.signal?.throwIfAborted();}
  return plan;
}
