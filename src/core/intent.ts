import {interactiveResponseIntent} from './presentation-intent';
import type {ChatMessage} from './providers/openai-compatible';
import {cleanSearchIntent,isConversationalRequest} from './search-policy';
import {isWebFollowUp,localDocumentQuestion,webForbidden} from './web-intent';
import {systemTime,timeRange,type SystemTime,type TimeRange} from './time-context';
import {extractTarget,identityCorrection,type EntityTarget} from './entity-target';

export interface IntentEntity {name:string;aliases:string[];domain?:string}
export function pythonWorkRequested(text:string):boolean {
  const action=/выполни|запусти|используй|обработай|проанализируй|извлеки|распакуй|сгенерируй|\b(?:export|extract|analyse|analyze|run|execute|use|process|convert)\b/iu;
  const material=/\b(?:python|zip|tar|csv|json|xml|xlsx)\b|архив/iu;
  return action.test(text)&&material.test(text);
}
export interface TaskIntent {
  version:1;id:string;rootQuestion:string;question:string;searchTopic:string;entities:IntentEntity[];
  goal:'conversation'|'calculation'|'clock'|'explanation'|'writing'|'guide'|'news'|'comparison'|'research'|'local'|'artifact';
  expected:'text'|'guide'|'table'|'overview';complexity:'simple'|'standard'|'complex';
  needsFreshness:boolean;needsTools:boolean;groups:('files'|'web'|'media'|'interactive'|'documents'|'compute'|'discovery')[];
  noWeb:boolean;followUp:boolean;revision:number;time?:TimeRange;clock:SystemTime;updatedAt:string;
  ambiguity?:{question:string;candidates:string[]};aspects:string[];subject?:EntityTarget;exploratory?:boolean;
}
// Entity aliases are data. The planner/agent uses the same pipeline for every
// topic; this catalog is deliberately independent of provider/model names.
const ENTITIES:{name:string;aliases:string[];pattern:RegExp;domain?:string;requires?:RegExp}[]=[
  {name:'Artificial intelligence',aliases:['ИИ','AI','искусственный интеллект'],pattern:/(?:^|[^\p{L}])(?:ии|ai)(?=$|[^\p{L}])|искусственн.{0,8}интеллект|artificial intelligence/iu},
  {name:'Honkai Star Rail',aliases:['HSR','ХСР','Хонкай Стар Рейл'],pattern:/honkai|хонкай|star rail|\bhsr\b|хср/iu},
  {name:'Castorice',aliases:['Кастория','Касторис'],pattern:/кастори[яиюе]|касторис|castorice/iu,domain:'Honkai Star Rail',requires:/honkai|хонкай|star rail|\bhsr\b|хср|castorice/iu},
  {name:'Genshin Impact',aliases:['Геншин','Геншен'],pattern:/генш[ие]н|genshin/iu},
  {name:'Korean manhwa',aliases:['манхва','корейские вебтуны'],pattern:/манхв|manhwa|korean webtoon/iu},
  {name:'Ollama',aliases:['Оллама'],pattern:/ollama|оллама/iu},
  {name:'LM Studio',aliases:[],pattern:/lm\s*studio/iu},
  {name:'llama.cpp',aliases:[],pattern:/llama\.cpp/iu},
  {name:'Minecraft',aliases:['Майнкрафт'],pattern:/minecraft|майнкрафт/iu},
];
export function entityNames(text:string):IntentEntity[]{return ENTITIES.filter(e=>e.pattern.test(text)&&(!e.requires||e.requires.test(text))).map(({name,aliases,domain})=>({name,aliases,domain}));}
export function publicSearchText(value:string):string{
  return cleanSearchIntent(value.replace(/```[\s\S]*?(?:```|$)/g,' ').replace(/(?:^|[\s("'])(?:[A-Za-z]:[\\/]|\\\\)[^\n,;!?]+/g,' ').replace(/https?:\/\/[^\s]+/g,u=>{try{const p=new URL(u);if(p.username||p.password||/localhost|^127\.|^10\.|^192\.168\./.test(p.hostname))return '';for(const key of [...p.searchParams.keys()])if(/key|token|password|secret|auth/i.test(key))p.searchParams.delete(key);return p.href;}catch{return '';}}).replace(/(?:api[_-]?key|password|passwd|secret|access[_-]?token|authorization)\s*[=:]\s*\S+/gi,' ').replace(/\b(?:Bearer|Basic)\s+\S+/gi,' ').replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,' ')).replace(/^(?:помоги(?:те)?\s+(?:мне\s+)?|help\s+(?:me\s+)?)/iu,'').trim();
}
export function isTaskRefinement(text:string):boolean{return identityCorrection(text)||isWebFollowUp(text)||/(?:информац\w*|данн\w*|ответ\w*|источник\w*).{0,30}(?:устар|стар\w*|неактуальн)|(?:устар|неактуальн).{0,30}(?:информац|данн|ответ|источник)|это\s+стар\w*|не\s+верно\s+для\s+версии/iu.test(text)||/^(?:(?:нет|не то|тогда|а|и|теперь|лучше)[,.:!\s]+)*(?:поищи|найди|ищи|нужны?|покажи)?\s*(?:ещ[её]|более\s+свеж|посвеж|поновее|за\s+(?:сегодня|вчера|последни|эт[уао])|на\s+этой|подробнее|короче|кратче|свежее|свежие|добавь|сравни\s+их|это\s+не|из\s+HSR|из\s+ХСР)/iu.test(text.trim())||/^(?:найди|собери|проверь)\s+(?:актуальные\s+)?данные[,\s]+(?:сравни|сопоставь|сделай)/iu.test(text.trim());}
function broadExplorationRequest(text:string,goal:TaskIntent['goal'],local:boolean):boolean{
  if(local||!['research','explanation'].includes(goal)||/новост|сравни|сравнен|рейтинг|топ\s*\d|сборк|гайд|пошаг|как\s+(?:сделать|настроить|установить|выбрать)|подробно|исследован|документац|код|пример|таблиц|источник/iu.test(text))return false;
  return /(?:найди|поищи|расскажи|дай|хочу|нужна|нужны|информац\w*|что\s+знаешь|что\s+такое|find|search|tell\s+me|information\s+about|what\s+is).{0,70}(?:\s(?:о|об|про|по|насч[её]т|about|on)\s+|$)/iu.test(text.trim())&&text.trim().length<240;
}
export function analyzeIntent(text:string,history:ChatMessage[]=[],previous?:TaskIntent,options:{attachments?:boolean;clock?:SystemTime}={}):TaskIntent{
  const clock=options.clock||systemTime();
  let prior=previous||(()=>{const old=[...history].reverse().find(m=>m.role==='user'&&typeof m.content==='string'&&!isTaskRefinement(m.content));return old&&typeof old.content==='string'?analyzeIntent(old.content,[],undefined,{clock}):undefined;})();
  if(previous&&identityCorrection(previous.rootQuestion)&&history.some(m=>m.role==='user'&&typeof m.content==='string'&&!isTaskRefinement(m.content)))prior={...analyzeIntent(previous.question,history,undefined,{clock}),id:previous.id};
  const lastAssistantMessage=[...history].reverse().find(m=>m.role==='assistant'&&typeof m.content==='string');
  const lastAssistant=lastAssistantMessage&&typeof lastAssistantMessage.content==='string'?lastAssistantMessage.content:'';
  const shortClarification=!!prior?.exploratory&&/[?？]\s*$/u.test(lastAssistant.trim())&&text.trim().length<=100&&!/[.!?]{2}|https?:\/\//iu.test(text);
  const followUp=!!prior&&(identityCorrection(text)||isTaskRefinement(text)||shortClarification||!!prior.ambiguity&&/hsr|хср|honkai|хонкай|город|греци/iu.test(text));
  const question=followUp?prior!.question+'; уточнение: '+cleanSearchIntent(text):text;
  const clean=cleanSearchIntent(question);let entities=entityNames(question);
  const candidate=extractTarget(text,followUp?prior?.subject:undefined,entities)||(!identityCorrection(text)&&followUp?prior?.subject:undefined);
  const subject=candidate?.kind==='entity'&&/сравни|compare|versus|\bvs\b/iu.test(question)?undefined:candidate;
  if(subject){if(subject.domain&&!entities.some(e=>e.name===subject.domain))entities.push({name:subject.domain,aliases:subject.domain==='Honkai Star Rail'?['HSR','ХСР']:[]});if(!entities.some(e=>e.name===subject.name))entities.push({name:subject.name,aliases:subject.aliases,domain:subject.domain});}
  const noWeb=webForbidden(text,history.length?history:followUp&&prior?[{role:'user',content:prior.question}]:[]);
  const news=/новост|latest news|recent announcements/iu.test(clean);
  const comparison=/сравни|сравнен|compare|versus|\bvs\b/iu.test(clean);
  const guide=/собрат|сборк|build|гайд|guide|пошагов|как\s+(?:настроить|выбрать|подобрать)/iu.test(clean);
  const calculation=/^(?:(?:сколько\s+(?:будет|равно)|посчитай|вычисли|calculate)\s*)?[\d\s.,()+*/×÷^%=-]+[?!.]?$/iu.test(clean);
  const compute=calculation||/посчитай|вычисл|рассчит|calculate|\d\s*[+*/×÷^=]/iu.test(clean);
  const clockQuestion=/^(?:какое\s+(?:сегодня\s+)?число|какая\s+(?:сегодня\s+)?дата|который\s+час|сколько\s+времени|какое\s+(?:сейчас\s+)?время|what(?:.s| is)?\s+(?:the\s+)?(?:date|time)(?:\s+today)?)[?!.\s]*$/iu.test(clean);
  const writing=(/^(?:напиши|расскажи.{0,80}истори|сочини|переведи|перепиши|исправь|write|translate)/iu.test(clean)||/расскажи.{0,60}(?:коротк|оригинальн|выдуманн).{0,35}истори/iu.test(text))&&!news;
  const python=pythonWorkRequested(clean);
  const local=options.attachments||python||localDocumentQuestion(question)||followUp&&prior?.goal==='local'||/файл|папк|терминал|powershell|\b(?:file|directory|folder|command)\b/iu.test(clean);
  const interactive=interactiveResponseIntent(clean);
  const conversational=!options.attachments&&(!clean||isConversationalRequest(text)||/^(?:как\s+(?:у\s+тебя\s+)?дела|как ты|how are you|спасибо)(?:[.!?\s]*)$/iu.test(clean));
  const goal:TaskIntent['goal']=conversational?'conversation':clockQuestion?'clock':interactive?'artifact':calculation?'calculation':local?'local':writing?'writing':news?'news':comparison?'comparison':guide?'guide':/исслед|документац|проверь|актуальн|найди|найти|search|research/iu.test(text)?'research':'explanation';
  const exploratory=followUp?false:broadExplorationRequest(text,goal,!!local);
  const freshnessCorrection=followUp&&/(?:информац\w*|данн\w*|ответ\w*|источник\w*).{0,30}(?:устар|стар\w*|неактуальн)|(?:устар|неактуальн).{0,30}(?:информац|данн|ответ|источник)|это\s+стар\w*|не\s+верно\s+для\s+версии/iu.test(text);
  const needsFreshness=!clockQuestion&&!noWeb&&!local&&!writing&&!conversational&&!calculation&&(news||guide||freshnessCorrection||/актуальн|текущ|свеж|сегодня|сейчас|последн.{0,15}(?:верси|релиз|новост)|документац|official documentation/iu.test(clean));
  const groups:TaskIntent['groups']=[];
  const documents=options.attachments||followUp&&prior?.groups.includes('documents');
  if(compute)groups.push('compute');if(documents)groups.push('documents');if(local&&(python||!documents||/[a-z]:[\\/]|\\\\[^\s]+|локальн[а-яё]*\s+файл|файл.{0,30}на\s+диске/iu.test(clean)))groups.push('files');if(interactive)groups.push('interactive');
  if(!noWeb&&!options.attachments&&!writing&&!conversational&&!calculation&&(needsFreshness||exploratory||goal==='research'||comparison||/^(?:найди|поищи|search|find)/iu.test(text.trim())))groups.push('web');
  if(!noWeb&&/картин|изображени|видео|трейлер|обложк|\b(?:image|video)\b/iu.test(clean))groups.push('media');
  if(groups.length||goal==='research'||comparison||goal==='explanation'&&!/^(?:что такое|объясни|как работает|почему|what is|explain)/iu.test(clean))groups.push('discovery');
  const time=needsFreshness?(followUp?timeRange(text,clock)||prior?.time:undefined)||timeRange(question,clock):undefined;
  const ambiguity=/кастори[яиюе]|касторис/iu.test(question)&&!entities.some(e=>e.name==='Honkai Star Rail')&&!/город|греци/iu.test(question)?{question:'Вы имеете в виду персонажа Honkai: Star Rail или город Кастория?',candidates:['Castorice — Honkai: Star Rail','Кастория — город в Греции']}:undefined;
  const gaming=entities.some(e=>e.domain||/Honkai|Genshin|Minecraft/.test(e.name));
  const gear=/Honkai/iu.test(entities.map(e=>e.domain||e.name).join(' '))?['Реликвии','Световые конусы']:/Genshin/iu.test(entities.map(e=>e.name).join(' '))?['Артефакты','Оружие']:['Снаряжение и альтернативы'];
  const aspects=news?['Событие','Дата публикации и события','Что изменилось','Первоисточник']:guide?gaming?['Механики','Характеристики',...gear,'Команды','Ротация и ограничения']:['Требования','Порядок действий','Варианты и ограничения','Проверка результата']:comparison?['Возможности','Интеграция и API','Ограничения','Практический выбор']:exploratory?['Идентификация темы','Ключевые сведения','Возможные направления продолжения']:['Факты по исходному вопросу'];
  return {version:1,id:followUp?prior!.id:crypto.randomUUID(),rootQuestion:followUp?prior!.rootQuestion:text,question,searchTopic:publicSearchText(followUp?prior!.searchTopic.slice(0,1400)+'; '+text:question),entities,goal,expected:guide?'guide':/таблиц|table/iu.test(clean)?'table':news?'overview':'text',complexity:conversational||calculation||clockQuestion||writing?'simple':exploratory?'standard':guide||news||comparison||/подроб|исслед/iu.test(text)?'complex':'standard',needsFreshness,needsTools:groups.some(g=>g!=='discovery'),groups,noWeb,followUp,revision:followUp?prior!.revision+1:0,time,clock,updatedAt:clock.now,ambiguity,aspects,subject,exploratory};
}
export function restoreIntent(value:unknown):TaskIntent|undefined{
  if(!value||typeof value!=='object')return;const v=value as Partial<TaskIntent>;
  if(v.version!==1||typeof v.rootQuestion!=='string'||typeof v.question!=='string'||typeof v.id!=='string'||!v.clock?.now)return;
  try{const base=analyzeIntent(v.question,[],undefined,{clock:systemTime(new Date(v.clock.now),v.clock.timeZone)});return {...base,id:v.id.slice(0,100),rootQuestion:v.rootQuestion.slice(0,24000),revision:Number.isSafeInteger(v.revision)?v.revision!:0,followUp:v.followUp===true};}catch{return;}
}
