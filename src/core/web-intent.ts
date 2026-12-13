import type {ChatMessage} from './providers/openai-compatible';
import {identityCorrection} from './entity-target';

const NO_WEB=/(?:не\s+(?:надо\s+|нужно\s+|следует\s+)?(?:ищи|искать|гугли|гуглить|используй\s+(?:интернет|поиск)|использовать\s+(?:интернет|поиск)|обращайся\s+к\s+интернету)|ничего\s+не\s+ищи|без\s+(?:веб[- ]?поиска|интернета|поиска\s+в\s+(?:интернете|сети))|do\s+not\s+(?:search|browse)|don['’]t\s+(?:search|browse)|no\s+web\s+search)/iu;
const YES_WEB=/(?:найди|поищи|ищи|проверь|посмотри|можно\s+искать).{0,35}(?:в\s+интернете|в\s+сети|онлайн)|(?:search|browse)\s+(?:the\s+)?(?:web|internet)/iu;
const PERSISTENT_NO_WEB=/(?:во\s+вс[её]м\s+(?:этом\s+)?(?:чате|диалоге)|в\s+(?:этом\s+)?(?:чате|диалоге)|никогда|всегда|до\s+(?:моего\s+)?разрешения|throughout|entire\s+(?:chat|conversation)|never\s+(?:search|browse))/iu;
export function explicitlyRequestsWeb(text:string):boolean {
  if(NO_WEB.test(text))return false;
  return YES_WEB.test(text)||/(?:разрешаю|разреши|включи|используй|с\s+помощью|через).{0,24}(?:веб[- ]?поиск|интернет|web\s*search)|(?:найди|поищи|ищи|найти|search|find).{0,90}(?:официальн.{0,12}сайт|гайд|источник|документац|веб[- ]?поиск|в интернете|онлайн)|^(?:сам\s+)?(?:найди|поищи|ищи)(?:\s+сам)?[.!?\s]*$/iu.test(text);
}
// Prohibitions apply to their task unless the user explicitly scopes them to
// the conversation. Only user turns can change this decision.
function inheritsWebPolicy(text:string):boolean {
  return isWebFollowUp(text)||identityCorrection(text)||/^(?:(?:а|и|ну|тогда|теперь|нет)[,\s]+)*(?:сейчас|это|так|почему|продолжи|продолжай|подробнее|короче|добавь|ещ[её]|сам\s+найди|что\s+случилось\s+с\s+поиск)/iu.test(text.trim());
}
export interface WebPolicy {forbidden:boolean;reason:'allowed'|'request_prohibition'|'task_prohibition'|'conversation_prohibition';messageIndex?:number}
export function webPolicy(text:string,history:ChatMessage[]=[]):WebPolicy {
  let decision:WebPolicy={forbidden:false,reason:'allowed'};
  for(const [index,message] of [...history,{role:'user' as const,content:text}].entries()){
    if(message.role!=='user'||typeof message.content!=='string')continue;
    const value=message.content;
    if(NO_WEB.test(value))decision={forbidden:true,reason:PERSISTENT_NO_WEB.test(value)?'conversation_prohibition':index===history.length?'request_prohibition':'task_prohibition',messageIndex:index};
    else if(explicitlyRequestsWeb(value))decision={forbidden:false,reason:'allowed'};
    else if(decision.reason!=='conversation_prohibition'&&!inheritsWebPolicy(value))decision={forbidden:false,reason:'allowed'};
  }
  return decision;
}
const FOLLOW_UP=/^(?:(?:а|и|ну|пожалуйста|тогда)\s+)*(?:проверь(?:\s+(?:это|ещ[её]|раз|снова|разок|пожалуйста|внимательнее|всё))*|перепроверь(?:\s+(?:это|ещ[её]|раз|снова))*|уточни|это\s+точно|ты\s+уверен[а]?|поищи\s+ещ[её]|check\s+(?:it\s+)?again|verify\s+(?:it\s+)?again)[.!?…\s]*$/iu;

// A request made entirely of research operations, amount/detail modifiers and
// references has no new subject. Unknown words (including new names/topics)
// deliberately prevent inheritance. Shared by task routing and query validation.
export function topiclessResearchRequest(text:string):boolean {
  const tokens=text.toLowerCase().match(/[\p{L}\d]+/gu)||[];
  const generic=/^(?:найди|найти|поищи|поищите|ищи|искать|найдите|собери|собрать|покажи|расскажи|изучи|пожалуйста|можешь|можете|ты|мне|а|и|ну|тогда|теперь|ещё|еще|снова|дальше|больше|меньше|много|более|менее|максимум|подробнее|подробно|детальнее|глубже|глубоко|тщательнее|побольше|дополнительн[а-яё]*|подробн[а-яё]*|информаци[а-яё]*|сведени[а-яё]*|подробност[а-яё]*|детал[ьи]|материал[а-яё]*|источник[а-яё]*|об|о|по|про|этом|этому|этой|это|ней|нему|нем|нём|них|неё|нее|его|её|ее|их|can|could|you|please|find|search|look|for|research|tell|show|me|more|further|additional|detailed|details|information|sources|materials|thoroughly|again|about|on|it|this|that|them|and|also|\d+)$/u;
  return tokens.length>0&&tokens.every(token=>generic.test(token))&&tokens.some(token=>/^(?:най|пои|ищ|иск|соб|пок|расскаж|изуч|подроб|информац|сведен|детал|источник|материал|ещ|больше|more|further|additional|find|search|research|details|information|sources|materials)/u.test(token));
}
export function isWebFollowUp(text:string):boolean {return topiclessResearchRequest(text)||FOLLOW_UP.test(text.trim())||/^(?:(?:нет|не то|тогда|а|и|лучше)[,.:!\s]+)*(?:поищи|найди|ищи|покажи)?\s*(?:более\s+свеж|посвеж|поновее|свежее|свежие|за\s+(?:сегодня|вчера|последни|эт[уао]))/iu.test(text.trim());}
// A user prohibition is enforced before model routing and before exposing any network tools.
export function webForbidden(text:string,history:ChatMessage[]=[]):boolean {
  return webPolicy(text,history).forbidden;
}
export function contextualWebIntent(text:string,history:ChatMessage[]=[]):string {
  if(!isWebFollowUp(text)&&!identityCorrection(text))return text;
  const previous=[...history].reverse().find(message=>message.role==='user'&&typeof message.content==='string'&&!isWebFollowUp(message.content)&&message.content.trim()&&!NO_WEB.test(message.content));
  return previous&&typeof previous.content==='string'?previous.content.slice(0,2000)+(topiclessResearchRequest(text)||/свеж|поновее|сегодня|вчера|последни/iu.test(text)?'; '+text:''):'';
}
export function localDocumentQuestion(text:string):boolean {
  return /(?:локальн|прикрепл[её]н|загруженн|предоставленн|этот|этом|мо[йи]|наши?х?).{0,35}(?:файл|документ|папк)|(?:файл|документ|папк).{0,40}(?:локальн|на\s+компьютере|на\s+диске)|(?:если\s+бы|представь|гипотетич).{0,100}(?:файл|документ|папк)/iu.test(text);
}

export function requestedWebUrls(text:string):string[]{
 return [...new Set((text.match(/https?:\/\/[^\s<>"«»\]]+/gi)||[]).map(value=>{
  let url=value.replace(/[.,;!?]+$/,'');
  while(url.endsWith(')')&&(url.match(/\)/g)||[]).length>(url.match(/\(/g)||[]).length)url=url.slice(0,-1);
  return url;
 }))];
}
export function pageReadRequest(command:string):boolean {
 const request=command.replace(/^(?:(?:можешь(?:\s+ли\s+ты)?|можете|пожалуйста)[,\s]+)*/i,'');
 if(/^(?:прочитай|прочти|прочесть|прочитать|открой|открыть|read)\s+файл(?:а)?\s/i.test(request))return false;
 return /^(?:(?:кратко|пожалуйста)[,\s]+)*(?:прочитай|прочти|прочесть|прочитать|открой|открыть|изучи|изучить|посмотри|посмотреть|перескажи|суммируй|read|summarize)(?=[,\s:])|^покажи\s+содержимое\s|^что\s+(?:на\s+этой\s+странице|по\s+этой\s+ссылке)/i.test(request);
}
