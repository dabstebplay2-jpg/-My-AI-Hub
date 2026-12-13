import { routeRequest, type Route } from './router';
import { cleanSearchIntent, isConversationalRequest } from './search-policy';
import { streamChat, type ChatMessage, type StreamParams } from './providers/openai-compatible';
import {contextualWebIntent,isWebFollowUp,localDocumentQuestion,webForbidden,topiclessResearchRequest} from './web-intent';
import {interactiveAnswerIntent} from './dynamic-ui';
import {analyzeIntent,type TaskIntent} from './intent';
export type SearchMode = 'auto' | 'on' | 'off';
export const normalizeSearchMode = (value: unknown): SearchMode => value === true || value === 'on' ? 'on' : value === false || value === 'off' ? 'off' : 'auto';
export async function resolveRequest(text: string, mode: SearchMode, params: Omit<StreamParams,'messages'>, attachments = false, history: ChatMessage[] = [], modelChoosesTools = false,task?:TaskIntent): Promise<Route> {
  const intentState=task||analyzeIntent(text,history,undefined,{attachments});
  const forbidden=webForbidden(text,history);
  const contextual=intentState.followUp&&topiclessResearchRequest(text)?intentState.question:contextualWebIntent(text,history);
  let local=routeRequest(text,false);
  if(local.kind==='chat'&&!attachments&&/(?:сделай|сделать|выполни|выполнить)\s+(?:это\s+)?сам(?:остоятельно)?/i.test(text)&&!/(?:^|[\s,])не\s/i.test(text)){
    const previous=[...history].reverse().find(message=>message.role==='user');
    if(previous&&typeof previous.content==='string'){
      const retry=routeRequest(previous.content,false);
      if(retry.kind==='tool'&&['list_files','read_file','local_search'].includes(retry.tool))local=retry;
    }
  }
  const network=(route:Route)=>route.kind==='tool'&&['web_search','read_webpage','image_search','video_search'].includes(route.tool);
  if(forbidden||mode==='off')return network(local)?{kind:'chat'}:local;
  if(local.kind!=='chat'&&!(local.kind==='tool'&&local.tool==='web_search'))return local;
  if(intentState.ambiguity||['conversation','calculation','clock','writing'].includes(intentState.goal))return network(local)?{kind:'chat'}:local;
  if(intentState.goal==='local'&&!/(?:найди|сверь|проверь|сравни).{0,50}(?:в интернете|в сети)|search.{0,20}web/iu.test(text))return network(local)?{kind:'chat'}:local;
  if(intentState.needsFreshness&&intentState.searchTopic&&!attachments&&!localDocumentQuestion(text))return {kind:'tool',tool:'web_search',args:{queries:[intentState.searchTopic],intent:intentState.searchTopic}};
  const explicitWeb=/(?:найди|поищи|сравни|проверь).{0,60}(?:в интернете|в сети|онлайн)|search.{0,30}(?:web|internet)/iu.test(text);
  if(!explicitWeb&&(interactiveAnswerIntent(text)||isConversationalRequest(text)||local.kind==='chat'&&/^(?:создай|напиши|сочини|переведи|перепиши|исправь)(?=\s)/iu.test(text)&&!/новост|актуальн|сегодня|последни.{0,15}(?:верси|релиз)/iu.test(text)))return network(local)?{kind:'chat'}:local;
  if((attachments||localDocumentQuestion(text))&&!explicitWeb)return network(local)?{kind:'chat'}:local;
  if(isWebFollowUp(text)&&!contextual)return {kind:'chat'};
  const explicit=routeRequest(contextual,mode==='on');
  if(isWebFollowUp(text)&&explicit.kind==='tool'&&explicit.tool!=='web_search')return {kind:'chat'};
  if(explicit.kind==='chat'&&!attachments&&/(?:сделай|сделать|выполни|выполнить)\s+(?:это\s+)?сам(?:остоятельно)?/i.test(text)&&!/(?:^|[\s,])не\s/i.test(text)){
    const previous=[...history].reverse().find(message=>message.role==='user');
    if(previous&&typeof previous.content==='string'){
      const retry=routeRequest(previous.content,false);
      if(retry.kind==='tool'&&['list_files','read_file','local_search','read_webpage'].includes(retry.tool))return retry;
    }
  }
  if(modelChoosesTools&&mode==='auto'&&network(explicit))return {kind:'chat'};
  if(explicit.kind!=='chat' || mode!=='auto' || isConversationalRequest(text)) return explicit;
  if(modelChoosesTools)return {kind:'chat'};
  const intent=cleanSearchIntent(contextual);
  if(attachments||localDocumentQuestion(text))return {kind:'chat'};
  if(isWebFollowUp(text)&&intent&&mode==='auto')return {kind:'tool',tool:'web_search',args:{queries:[intent],intent}};
  const fresh=/(?:что нового|последни[ейх]\s+(?:новости|версии|версия)|актуальн|новост|погод|курс\s+(?:доллар|евро|валют)|цены?\s+на|сколько\s+стоит|расписани|баннер[ыа]?|дата\s+выхода|кто\s+сейчас|сегодняшн|сейчас\s+(?:стоит|доступн)|latest\s+(?:news|version|release)|current\s+(?:price|weather|version))/i.test(intent);
  if(fresh && !/^(?:напиши|создай|исправь|перепиши|сочини|реши|переведи)\s/i.test(text.trim())) return {kind:'tool',tool:'web_search',args:{queries:[intent],intent}};
  if(attachments || /^(?:напиши|создай|исправь|перепиши|сочини|реши|переведи|продолжи|используй|нарисуй)\s/i.test(text.trim())) return {kind:'chat'};
  let search=false;
  try {
    let answer='';
    const cap=params.reasoning?.capability;
    const quick=cap?.choices.find(choice=>['none','off','minimal','low'].includes(choice.id));
    const reasoning=quick && cap ? {capability:cap,choice:quick.id,budget:1024} : {capability:null,choice:'auto'};
    const signal=params.signal ? AbortSignal.any([params.signal,AbortSignal.timeout(4000)]) : AbortSignal.timeout(4000);
    for await (const chunk of streamChat({...params,reasoning,signal,messages:[{role:'system',content:'ROUTE_DECISION: Decide if answering this request requires web retrieval. Return ONLY {"search":true} or {"search":false}. Use true for changing facts, current events, product/game versions and releases, prices, schedules, external documentation that must be verified, finding sites or sources. Use false for greetings, questions about the assistant, ordinary conversation, writing/editing/code generation, maths, translation, explanations of stable concepts, and analysis of supplied files. Resolve short follow-ups using the conversation. Do not answer the user and do not execute tools.'},{role:'user',content:JSON.stringify({question:text,context:history.slice(-4).map(message=>({role:message.role,content:typeof message.content==='string'?message.content.slice(0,700):'[attachment]'}))})}]})) {
      if(chunk.type==='content') answer+=chunk.text; if(answer.length>2000) throw new Error('Decision too large');
    }
    const value:unknown=JSON.parse(answer.replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));
    search=!!value && typeof value==='object' && !Array.isArray(value) && (value as {search?:unknown}).search===true;
  } catch { params.signal?.throwIfAborted(); search=fresh; }
  return search ? {kind:'tool',tool:'web_search',args:{queries:[intent],intent}} : {kind:'chat'};
}
