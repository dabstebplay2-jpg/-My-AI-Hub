import { request } from '../native';
import { reasoningBody, ReasoningRejectedError, type ReasoningRequest } from '../reasoning';
import {toolDiagnostic} from '../tool-diagnostics';
import {ToolCallStream, type ToolCall, type ToolDefinition} from './tool-call-stream';
import {fitRequestContext,generationParameters,isContextOverflow,ContextCapacityError,DEFAULT_OUTPUT_TOKENS,MAX_OUTPUT_TOKENS} from '../generation-policy';
import type {ModelContext} from '../model-context';
import {capabilitiesFromMetadata,resolveModelCapabilities,countInputTokens,serviceURL,type CapabilityParams,type ModelCapabilities} from '../model-capabilities';
import {contextBreakdown,materializeSections,selectRequestTools,type ContextSection,type ContextBreakdown} from '../request-context';
import {estimateRequestTokens,requiredUserContext} from '../generation-policy';
export type {ToolCall, ToolDefinition} from './tool-call-stream';

export interface Attachment { id?: string; name: string; type: string; dataUrl?: string; text?: string; error?: string; document?:import('../documents').AttachedDocument }
export type MessageContent = string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
export interface ChatMessage { contextKind?:ContextSection['kind']; role: 'system' | 'user' | 'assistant' | 'tool'; content: MessageContent; tool_calls?:ToolCall[]; tool_call_id?:string; tool_name?:string; reasoning_content?:string; thinking?:string }
export interface StreamParams extends CapabilityParams {
  messages: ChatMessage[];
  transport?:typeof request;
  reasoning?: ReasoningRequest;
  tools?: ToolDefinition[];
  maxOutputTokens?:number;
  simpleTask?:boolean;
  temperature?:number;
  context?:ModelContext;
  capabilities?:ModelCapabilities;
  contextSections?:ContextSection[];
  onToolsPrepared?:(tools:ToolDefinition[])=>void;
  contextQuestion?:string;
  responsePlan?:import('../response-policy').ResponsePlan;
  contextPressure?:number;
  onContextPrepared?:(messages:ChatMessage[],summary:string)=>void;
  onRequest?:(context:RequestContextDiagnostic)=>void;
  onUsage?:(usage:{inputTokens?:number;outputTokens?:number})=>void;
}
export interface RequestContextDiagnostic {reasoningSelection?:{choice:string;adapter?:string;parameters:Record<string,unknown>};estimatedInputTokens:number;requestedWindow?:number;outputLimit:number;modelMaximum?:number;allocatedWindow?:number;contextSource?:ModelContext['source'];inputBudget?:number;beforeCompactionTokens?:number;compacted?:boolean;requestBytes?:number;messageCount?:number;provider?:string;model?:string;availableWindow?:number;maxModelOutput?:number;reasoningReserve?:number;safetyReserve?:number;countSource?:string;breakdown?:ContextBreakdown;reductions?:string[];stopReason?:string;toolSupport?:string;imageSupport?:string}
export interface StreamChunk { type: 'reasoning' | 'content' | 'tool_calls'; text: string; toolCalls?: ToolCall[] }
export class OutputLimitError extends Error {
  constructor(public provider:string,public outputTokens:number,public nextBudget?:number){super(`${provider}: достигнут лимит ${outputTokens} выходных токенов. Незавершённые вызовы не выполнены.`);this.name='OutputLimitError';}
}
export class IncompleteStreamError extends Error {
  constructor(){super('Поток Ollama оборвался без сообщения о завершении.');this.name='IncompleteStreamError';}
}
const tokenCalibration=new Map<string,number>();
const systemUpperBounds=new Map<string,{tokens:number;expires:number}>();
export function resetRequestTokenCalibration(){tokenCalibration.clear();systemUpperBounds.clear();}

function parseEvent(event: string, calls: ToolCallStream,onUsage?:StreamParams['onUsage']): { done: boolean; chunks: StreamChunk[]; finish?: string } {
  const data = event.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n').trim();
  if (!data) return { done: false, chunks: [] };
  if (data === '[DONE]') return { done: true, chunks: [] };
  let parsed;
  try { parsed = JSON.parse(data); } catch { throw new Error('Провайдер прислал некорректное SSE-событие.'); }
  if (parsed.error) throw new Error(typeof parsed.error === 'string' ? parsed.error : parsed.error.message || 'Ошибка потока провайдера');
  const usage=parsed.usage||parsed.message?.usage;
  if(usage)onUsage?.({inputTokens:usage.prompt_tokens??usage.input_tokens,outputTokens:usage.completion_tokens??usage.output_tokens});
  const delta = parsed.choices?.[0]?.delta;
  calls.add(delta?.tool_calls);
  const finish = parsed.choices?.[0]?.finish_reason ?? (parsed.type==='message_delta'?(parsed.delta?.stop_reason==='max_tokens'?'length':parsed.delta?.stop_reason):undefined);
  if (finish === 'content_filter') throw new Error('Ответ провайдера заблокирован content_filter. Вызовы не выполнены.');
  const chunks: StreamChunk[] = [];
  const reasoning = delta?.reasoning_content ?? delta?.reasoning;
  if (typeof reasoning === 'string' && reasoning) chunks.push({ type: 'reasoning', text: reasoning });
  if (typeof delta?.content === 'string' && delta.content) chunks.push({ type: 'content', text: delta.content });
  if (parsed.type === 'content_block_delta') {
    if (parsed.delta?.type === 'thinking_delta' && typeof parsed.delta.thinking === 'string') chunks.push({ type: 'reasoning', text: parsed.delta.thinking });
    if (parsed.delta?.type === 'text_delta' && typeof parsed.delta.text === 'string') chunks.push({ type: 'content', text: parsed.delta.text });
  }
  if (parsed.type === 'content_block_start' && typeof parsed.content_block?.text === 'string' && parsed.content_block.text) chunks.push({ type: 'content', text: parsed.content_block.text });
  if (parsed.type === 'message_stop') return { done: true, chunks };
  return { done: false, chunks, finish };
}

function nativeMessages(messages: ChatMessage[], anthropic: boolean): Record<string, unknown>[] {
  return messages.filter(message => !anthropic || message.role !== 'system').map(message => {
    if (!anthropic && message.role === 'tool') return {role:'tool', content:message.content, tool_name:message.tool_name};
    if (!anthropic && message.tool_calls?.length) return {role:'assistant', content:message.content, ...(message.thinking ? {thinking:message.thinking} : {}), tool_calls:message.tool_calls.map(call => {
      // Malformed arguments were rejected by the dispatcher. Keep the failed call in
      // the native transcript so Ollama can read its error result and recover.
      let args:unknown;try{args=JSON.parse(call.function.arguments);}catch{args={};}
      return {type:'function',function:{name:call.function.name,arguments:args&&typeof args==='object'&&!Array.isArray(args)?args:{}}};
    })};
    if (typeof message.content === 'string') {const {contextKind,...native}=message;return native;}
    const texts = message.content.flatMap(part => part.type === 'text' ? [part.text] : []);
    if (!anthropic) {
      const images = message.content.flatMap(part => {
        if (part.type !== 'image_url') return [];
        const match = part.image_url.url.match(/^data:image\/[\w+.-]+;base64,(.+)$/s);
        if (!match) throw new Error('Ollama: прикрепите изображение файлом, а не внешней ссылкой.');
        return [match[1]];
      });
      return { role: message.role, content: texts.join('\n'), ...(images.length ? { images } : {}) };
    }
    return { role: message.role, content: message.content.map(part => {
      if (part.type === 'text') return part;
      const match = part.image_url.url.match(/^data:(image\/[\w+.-]+);base64,(.+)$/s);
      return { type: 'image', source: match ? { type: 'base64', media_type: match[1], data: match[2] } : { type: 'url', url: part.image_url.url } };
    }) };
  });
}

export async function* streamChat(params: StreamParams): AsyncGenerator<StreamChunk> {
  if(params.transport&&(!params.capabilities||params.capabilities.counter||params.apiKey||params.headers)){
    throw new Error('Scoped model transport requires explicit capabilities without credentials or network counters');
  }
  params.signal?.throwIfAborted();
  const anthropic = params.providerId === 'anthropic'||params.protocol==='anthropic'; const ollama = params.providerId === 'ollama'||params.protocol==='ollama'||params.overrides?.adapter==='ollama';
  const detected=params.capabilities??(params.context?capabilitiesFromMetadata(params,ollama?'ollama':anthropic?'anthropic':params.providerAdapter==='llamacpp'?'llamacpp':params.providerId==='openai'?'openai':'compatible'):await resolveModelCapabilities(params));
  const capacity:ModelCapabilities={...detected,...params.context};
  const questionValue=params.contextQuestion||[...params.messages].reverse().find(message=>message.role==='user')?.content;
  const question=typeof questionValue==='string'?questionValue:'';
  const chosen=selectRequestTools(params.tools||[],params.messages,capacity,question);
  params={...params,tools:chosen.tools};params.onToolsPrepared?.(chosen.tools);
  const reductions=[...capacity.notes,...chosen.reductions];
  const safety=Math.max(96,Math.min(2048,Math.floor(capacity.window*.08)));
  const pressure=Math.max(.3,Math.min(1,params.contextPressure??1));
  const calibrationKey=new URL(params.endpoint).origin+'\n'+params.model;
  let factor=tokenCalibration.get(calibrationKey)||1;
  const short=/^(?:привет|здравствуй|hello|hi|спасибо|thanks)[\s,.!?]*$/iu.test(question.trim());
  const extra=reasoningBody(params.endpoint,params.model,params.reasoning,params.providerId);
  const systems=params.messages.filter(m=>m.role==='system');
  // Ollama prompt_eval_count includes the complete prompt. Therefore it also
  // bounds this identical system prefix from above, independently of tokenizer
  // efficiency. Never apply its discount to new documents, tools or images.
  // Anthropic usage can omit cache-read tokens; its count_tokens API is used
  // instead. Unknown compatible APIs do not establish this measurement.
  const visualPrefix=requiredUserContext(params.messages,question).filter(message=>Array.isArray(message.content)&&message.content.some(part=>part.type==='image_url'));
  const prefix=[...systems,...visualPrefix];
  // The existing measured-prefix cache also covers an identical image payload.
  // A complete Ollama input measurement bounds this unchanged prefix from above;
  // new tools, images, instructions or server windows invalidate its identity.
  const systemKey=ollama?[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([params.endpoint,params.model,params.apiKey,params.headers,capacity.window,extra,prefix,...(visualPrefix.length?[chosen.tools]:[])]))))].map(v=>v.toString(16).padStart(2,'0')).join(''):'';
  const measuredSystem=systemUpperBounds.get(systemKey);
  const discount=measuredSystem&&measuredSystem.expires>Date.now()?Math.max(0,estimateRequestTokens(prefix,visualPrefix.length?chosen.tools:[])-measuredSystem.tokens):0;
  const estimate=(messages:ChatMessage[])=>Math.ceil(Math.max(0,estimateRequestTokens(messages,chosen.tools)-discount)*factor);
  if(discount)reductions.push(visualPrefix.length?'Неизменные инструкции, изображение и схемы оценены совместно сверху по фактическому расходу Ollama с запасом 15%; новые данные сохраняют свой бюджет.':'Системная часть оценена сверху по фактическому расходу Ollama с запасом 15%; инструкции не сокращены.');
  if(capacity.thinkingSupport===false&&params.reasoning?.choice&&params.reasoning.choice!=='auto'&&!['none','off'].includes(params.reasoning.choice))throw new Error('Модель не поддерживает запрошенный режим мышления. Выберите Авто или выключите мышление.');
  const thinking=extra.thinking as {type?:string;budget_tokens?:number}|undefined;
  const reasoningReserve=thinking?.type==='enabled'?thinking.budget_tokens||0:0;
  const requestedFor=(budget:number)=>params.overrides?.maxOutputTokens??Math.max(budget,typeof extra.max_tokens==='number'?extra.max_tokens:0,reasoningReserve?reasoningReserve+256:0);
  const budget=params.maxOutputTokens??params.responsePlan?.desiredOutputTokens??DEFAULT_OUTPUT_TOKENS;
  const requested=requestedFor(budget);
  const minimum=reasoningReserve?reasoningReserve+256:128;
  const mandatory=[...systems];
  mandatory.push(...requiredUserContext(params.messages,question));
  const mandatoryEstimate=estimate(mandatory);
  const room=capacity.window-safety-mandatoryEstimate-512;
  const effectiveOutput=(limit:number)=>{
    const target=Math.max(minimum,Math.min(limit,short?512:Math.floor(capacity.window/(limit>8192?2:params.responsePlan?.depth==='detailed'?3:4))));
    return Math.floor(Math.min(limit,capacity.maxOutputTokens??Infinity,target,Math.max(minimum,room)));
  };
  const output=effectiveOutput(requested);
  // A larger requested budget is useful only if it changes the limit on the wire.
  const outputLimit=()=>{
    const next=Math.min(MAX_OUTPUT_TOKENS,budget*2);
    const grows=next>budget&&effectiveOutput(requestedFor(next))>output;
    return new OutputLimitError(ollama?'Ollama':anthropic?'Anthropic':'OpenAI-compatible',output,grows?next:undefined);
  };
  if(output<requested)reductions.push('Резерв генерации адаптирован к задаче и доступному окну.');
  const generation=generationParameters({endpoint:params.endpoint,model:params.model,reasoning:params.reasoning,simpleTask:params.simpleTask,maxOutputTokens:params.maxOutputTokens,adaptiveOutput:output,temperature:params.temperature,ollama,openai:capacity.outputParameter==='max_completion_tokens',inputCharacters:0,context:capacity});
  const inputBudget=Math.floor(Math.min(capacity.maxInputTokens??Infinity,capacity.window-output-safety)*pressure);
  const allSections=materializeSections(params.contextSections||[],question,Number.MAX_SAFE_INTEGER);
  const base=params.messages.filter(m=>!m.contextKind);
  const uncut=[...base.filter(m=>m.role==='system'),...allSections.messages,...base.filter(m=>m.role!=='system')];
  const sectionBudget=estimate(uncut)<=inputBudget?Number.MAX_SAFE_INTEGER:Math.max(0,Math.min(inputBudget*.5,(inputBudget-mandatoryEstimate-256)*.7));
  const sections=materializeSections(params.contextSections||[],question,sectionBudget);
  reductions.push(...sections.reductions);
  const messages=[...base.filter(m=>m.role==='system'),...sections.messages,...base.filter(m=>m.role!=='system')];
  const endpoint=ollama?serviceURL(params.endpoint,'/api/chat'):params.endpoint;
  const makeBody=(messages:ChatMessage[])=>{
    const clean=messages.map(({contextKind,thinking,tool_name,...m})=>m);
    if(anthropic){const {max_tokens:ignored,...anthropicExtra}=extra;return {model:params.model,messages:nativeMessages(messages,true),system:messages.filter(m=>m.role==='system').map(m=>typeof m.content==='string'?m.content:'').join('\n\n'),...anthropicExtra,max_tokens:output,stream:true};}
    return {model:params.model,messages:ollama?nativeMessages(messages,false):clean,stream:true,...generation.body,...(chosen.tools.length?{tools:chosen.tools,...(!ollama?{tool_choice:'auto'}:{})}:{})};
  };
  const countBody=(messages:ChatMessage[])=>{const {stream,max_tokens,...body}=makeBody(messages) as Record<string,unknown>;return body;};
  const countedBefore=await countInputTokens(params,capacity,messages,chosen.tools,countBody(messages));
  if(countedBefore!==undefined)factor=countedBefore/Math.max(1,estimateRequestTokens(messages,chosen.tools)-discount);
  let packed:ReturnType<typeof fitRequestContext>;
  const countSource=countedBefore!==undefined?'provider-tokenizer':discount?visualPrefix.length?'measured-visual-prefix-estimate':'measured-system-estimate':'conservative-estimate';
  const breakdown=(messages:ChatMessage[])=>{const d=contextBreakdown(messages,chosen.tools);if(visualPrefix.length&&discount)d.calibrationAdjustment=-discount;else d.system=Math.max(0,d.system-discount);return d;};
  const context:RequestContextDiagnostic={estimatedInputTokens:estimate(messages),requestedWindow:ollama?capacity.window:undefined,availableWindow:capacity.window,outputLimit:output,modelMaximum:capacity.modelMaximum,allocatedWindow:capacity.allocatedWindow,contextSource:capacity.source,inputBudget,beforeCompactionTokens:estimate(messages),compacted:false,provider:capacity.provider,model:params.model,maxModelOutput:capacity.maxOutputTokens,reasoningReserve,safetyReserve:safety,countSource,breakdown:breakdown(messages),reductions,toolSupport:String(capacity.toolSupport),imageSupport:String(capacity.imageSupport)};
  try{
    if(reasoningReserve&&output<minimum)throw new ContextCapacityError(capacity.window,'Бюджет мышления превышает доступный лимит ответа. Уменьшите его в настройках мышления.');
    if(capacity.imageSupport===false&&messages.some(m=>Array.isArray(m.content)&&m.content.some(p=>p.type==='image_url')))throw new Error('Выбранная модель не принимает изображения. Выберите модель с поддержкой изображений; вложение сохранено.');
    packed=fitRequestContext(messages,chosen.tools,Math.floor(inputBudget/Math.max(.01,factor)+discount),question,capacity.window,!ollama);
    const countedAfter=packed.compacted?await countInputTokens(params,capacity,packed.messages,chosen.tools,countBody(packed.messages)):countedBefore;
    const finalTokens=countedAfter??estimate(packed.messages);
    if(finalTokens>inputBudget)throw new ContextCapacityError(capacity.window,'После упаковки запрос превышает доступный входной бюджет. Результаты сохранены.');
    context.countSource=countedAfter!==undefined?'provider-tokenizer':countedBefore!==undefined?'provider-calibrated-estimate':countSource;context.estimatedInputTokens=finalTokens;context.beforeCompactionTokens=countedBefore??estimate(messages);context.compacted=packed.compacted||sections.reductions.length>0;context.breakdown=breakdown(packed.messages);context.messageCount=packed.messages.length;
    if(packed.compacted)reductions.push('История и результаты инструментов упакованы; исходные данные сохранены.');
  }catch(error){context.stopReason=error instanceof Error?error.message:String(error);params.onRequest?.(context);toolDiagnostic('provider.context_rejected',context,[params.apiKey||'']);if(error instanceof ContextCapacityError)error.diagnostic=context;throw error;}
  params={...params,messages:packed.messages};params.onContextPrepared?.(packed.messages,packed.summary);
  const recordUsage=(usage:{inputTokens?:number;outputTokens?:number})=>{
    if(systemKey&&usage.inputTokens&&usage.inputTokens>0){
      const upper=Math.ceil(usage.inputTokens*1.15);
      systemUpperBounds.set(systemKey,{tokens:Math.min(upper,measuredSystem&&measuredSystem.expires>Date.now()?measuredSystem.tokens:Infinity),expires:Date.now()+300000});
      if(systemUpperBounds.size>32)systemUpperBounds.delete(systemUpperBounds.keys().next().value!);
    }
    if(usage.inputTokens&&usage.inputTokens>Math.max(1,packed.after-discount)){tokenCalibration.set(calibrationKey,Math.max(factor,usage.inputTokens/Math.max(1,packed.after-discount)*1.12));if(tokenCalibration.size>32)tokenCalibration.delete(tokenCalibration.keys().next().value!);}
    params.onUsage?.(usage);
  };
  const body=makeBody(packed.messages);
  const serializedBody=JSON.stringify(body);
  context.reasoningSelection={choice:params.reasoning?.choice||'auto',adapter:params.reasoning?.capability?.adapter,parameters:Object.fromEntries(Object.entries(body).filter(([key])=>['reasoning_effort','reasoning','think','thinking','output_config','provider'].includes(key)))};
  context.requestBytes=new TextEncoder().encode(serializedBody).length;
  params.onRequest?.(context);toolDiagnostic('provider.context',{model:params.model,...context},[params.apiKey||'']);
  const secrets = [params.apiKey || ''];
  if (params.tools?.length) toolDiagnostic('provider.request', {protocol:ollama?'ollama':anthropic?'anthropic':'openai', model:params.model, outputTokens:generation.maxOutputTokens,thinking:generation.thinking,tools:params.tools, messages:params.messages.map(message=>({role:message.role, tool_call_id:message.tool_call_id, tool_name:message.tool_name, tool_calls:message.tool_calls?.map(call=>({id:call.id,name:call.function.name}))}))}, secrets);
  const res = await (params.transport??request)(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json',
      ...(anthropic ? { 'x-api-key': params.apiKey || '', 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' } : params.apiKey ? { Authorization: `Bearer ${params.apiKey}` } : {}), ...params.headers },
    body: serializedBody, signal: params.signal, redirect: capacity.adapter==='llamacpp'?'error':undefined,
  });
  if (!res.ok) {
    const body = await res.text();
    let message = body.slice(0, 1000);
    try { const error = JSON.parse(body); message = error.error?.message || error.message || message; } catch { /* Keep server response. */ }
    if(params.apiKey)message=message.replaceAll(params.apiKey,'[REDACTED]');
    if([400,422].includes(res.status)&&params.reasoning?.choice&&params.reasoning.choice!=='auto'&&/reasoning|thinking|think\b|effort|budget_tokens/i.test(message))throw new ReasoningRejectedError(res.status,message,params.reasoning);
    if(ollama&&res.status===403)throw new Error('Ollama отклонила запрос (HTTP 403). Проверьте OLLAMA_ORIGINS для адреса приложения (http://tauri.localhost или https://tauri.localhost), затем полностью перезапустите Ollama. DabsteB не меняет защиту сервера автоматически. '+message);
    if(isContextOverflow(new Error(message)))throw new ContextCapacityError(capacity?.window??65536,`HTTP ${res.status}: ${message}`);
    throw new Error(`HTTP ${res.status}: ${message}`);
  }
  if (!res.body) throw new Error('Провайдер вернул пустой поток.');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const calls = new ToolCallStream();
  let complete = false;
  const finishCalls = (): StreamChunk[] => {
    const toolCalls = calls.finish(complete);
    if (params.tools?.length || toolCalls.length) toolDiagnostic('provider.response', {model:params.model, complete, tool_calls:toolCalls.map(call=>{
      // Argument structure is enough to debug dispatch. Values may contain file
      // contents, credentials or commands, so never put them in console logs.
      let args:unknown;try{const parsed=JSON.parse(call.function.arguments);args=parsed&&typeof parsed==='object'?Object.fromEntries(Object.entries(parsed).map(([key,value])=>[key,{type:Array.isArray(value)?'array':typeof value,...(typeof value==='string'?{characters:value.length}:{})}])):'[not an object]';}catch{args='[invalid JSON]';}
      return {id:call.id,name:call.function.name,arguments:args};
    })}, secrets);
    return toolCalls.length ? [{type:'tool_calls', text:'', toolCalls}] : [];
  };
  const cancel = () => { void reader.cancel().catch(() => {}); };
  params.signal?.addEventListener('abort', cancel, { once: true });
  try {
    while (true) {
      params.signal?.throwIfAborted();
      const { done, value } = await reader.read();
      params.signal?.throwIfAborted();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, '\n');
      if (ollama) {
        let newline: number;
        while ((newline = buffer.indexOf('\n')) >= 0 || (done && !!buffer.trim())) {
          const line = newline >= 0 ? buffer.slice(0, newline) : buffer; buffer = newline >= 0 ? buffer.slice(newline + 1) : '';
          if (!line.trim()) continue;
          const event = JSON.parse(line);
          if (event.error) {if(isContextOverflow(new Error(String(event.error))))throw new ContextCapacityError(capacity?.window??65536,String(event.error));throw new Error(String(event.error));}
          if(event.done===true)recordUsage({inputTokens:event.prompt_eval_count,outputTokens:event.eval_count});
          calls.add(event.message?.tool_calls, true);
          if (typeof event.message?.thinking === 'string' && event.message.thinking) yield { type: 'reasoning', text: event.message.thinking };
          if (typeof event.message?.content === 'string' && event.message.content) yield { type: 'content', text: event.message.content };
          if (event.done===true) { if (event.done_reason === 'length') throw outputLimit(); complete = true; yield* finishCalls(); return; }
        }
        if (done) {
          // Keep the stricter unfinished-tool error. Plain text is partial too.
          calls.finish(false);
          throw new IncompleteStreamError();
        }
        continue;
      }
      let boundary: number;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const event = parseEvent(buffer.slice(0, boundary), calls,recordUsage);
        buffer = buffer.slice(boundary + 2);
        yield* event.chunks;
        if(event.finish==='length')throw outputLimit();
        if (event.finish) complete = true;
        if (event.done) { complete = true; yield* finishCalls(); return; }
      }
      if (done) {
        if (buffer.trim()) { const event = parseEvent(buffer,calls,recordUsage); yield* event.chunks; if(event.finish==='length')throw outputLimit();if(event.done || event.finish) complete = true; }
        yield* finishCalls();
        return;
      }
    }
  } catch(error) {
    if(params.tools?.length)toolDiagnostic('provider.error',{model:params.model,aborted:params.signal?.aborted===true,error:error instanceof Error?error.message:String(error)},secrets);
    throw error;
  } finally {
    params.signal?.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function fetchModels(endpoint: string, apiKey?: string, signal?: AbortSignal, extraHeaders?: Record<string, string>): Promise<string[]> {
  try {
    const headers: Record<string, string> = { ...extraHeaders, ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) };
    const response = await request(endpoint, { headers, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000) });
    if (!response.ok) return [];
    const data = await response.json();
    const items: unknown[] = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];
    return [...new Set(items.flatMap(item => {
      if (!item || typeof item !== 'object') return [];
      const model = item as { id?: unknown; name?: unknown };
      const name = model.id ?? model.name;
      return typeof name === 'string' ? [name] : [];
    }))];
  } catch { return []; }
}
