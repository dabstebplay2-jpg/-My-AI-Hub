import {request} from './native';
import {resolveModelContext,type ModelContext} from './model-context';
import type {ChatMessage,ToolDefinition} from './providers/openai-compatible';
import type {ProviderConfig} from '../config/providers';

export type Support=boolean|'unknown';
export type ModelAdapter='auto'|'ollama'|'lmstudio'|'llamacpp'|'openai'|'anthropic'|'compatible';
export interface ModelOverrides {
  adapter?:ModelAdapter; contextWindow?:number; maxOutputTokens?:number; ollamaNumCtx?:number;
  tools?:boolean; vision?:boolean; audio?:boolean; thinking?:boolean;
  video?:boolean; structured?:boolean; purposes?:import('./model-catalog').ModelPurpose[];
  reasoning?: { adapter:import('./reasoning').ReasoningCapability['adapter']; values:(string|boolean)[]; default?:string; route?:string; adaptive?:boolean; minBudget?:number; maxBudget?:number; source:string };
  outputParameter?:'max_tokens'|'max_completion_tokens';
}
export interface ModelCapabilities extends ModelContext {
  provider:string;model:string;adapter:Exclude<ModelAdapter,'auto'>;
  toolSupport:Support; imageSupport:Support; audioSupport:Support; thinkingSupport:Support;
  adapterTools:boolean; outputParameter:'max_tokens'|'max_completion_tokens';
  maxInputTokens?:number; counter?:'llamacpp'|'anthropic'; notes:string[];
}
export interface CapabilityParams {endpoint:string;model:string;providerId?:string;providerAdapter?:ProviderConfig['adapter'];protocol?:ProviderConfig['protocol'];modelsEndpoint?:string;apiKey?:string;headers?:Record<string,string>;signal?:AbortSignal;overrides?:ModelOverrides}
const cache=new Map<string,{expires:number;value:Record<string,unknown>;adapter:ModelCapabilities['adapter']}>();
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const num=(...values:unknown[])=>values.find(v=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0) as number|undefined;
const support=(...values:unknown[]):Support=>{for(const v of values){if(typeof v==='boolean')return v;if(obj(v)&&typeof v.supported==='boolean')return v.supported;if(obj(v)&&['supported','unsupported'].includes(String(v.status)))return v.status==='supported';}return 'unknown';};
export const capabilityKey=(provider:string,model:string)=>JSON.stringify([provider,model]);
export function serviceURL(endpoint:string,path:string):string {
  const url=new URL(endpoint);url.search='';url.hash='';
  url.pathname=url.pathname.replace(/\/(?:v1\/)?(?:chat\/completions|messages|api\/chat)\/?$/,'').replace(/\/$/,'')+path;
  return url.href;
}
function headers(p:CapabilityParams){return {'Content-Type':'application/json',...(p.protocol==='anthropic'||p.providerId==='anthropic'?{'x-api-key':p.apiKey||'','anthropic-version':'2023-06-01','anthropic-dangerous-direct-browser-access':'true'}:p.apiKey?{Authorization:'Bearer '+p.apiKey}:{}),...p.headers};}
async function json(p:CapabilityParams,url:string,body?:unknown,redirect?:RequestRedirect):Promise<Record<string,unknown>|undefined>{
  try{const r=await request(url,{headers:headers(p),redirect:redirect??(p.providerAdapter==='llamacpp'?'error':undefined),...(body!==undefined?{method:'POST',body:JSON.stringify(body)}:{}),signal:p.signal?AbortSignal.any([p.signal,AbortSignal.timeout(2500)]):AbortSignal.timeout(2500)});if(!r.ok)return;const d:unknown=await r.json();return obj(d)?d:undefined;}catch{p.signal?.throwIfAborted();return;}
}
export function capabilitiesFromMetadata(p:CapabilityParams,adapter:ModelCapabilities['adapter'],raw:Record<string,unknown>={}):ModelCapabilities {
  const top=obj(raw.top_provider)?raw.top_provider:{};const caps={...(obj(top.capabilities)?top.capabilities:{}),...(obj(raw.capabilities)?raw.capabilities:{})};
  const parameters=Array.isArray(top.supported_parameters)?top.supported_parameters:Array.isArray(raw.supported_parameters)?raw.supported_parameters:undefined;
  const architecture=obj(raw.architecture)?raw.architecture:{};
  const modalities=Array.isArray(architecture.input_modalities)?architecture.input_modalities:Array.isArray(raw.input_modalities)?raw.input_modalities:undefined;
  const loaded=Array.isArray(raw.loaded_instances)?raw.loaded_instances.filter(obj):[];
  // Multiple replicas can have different allocations; use the smallest matching
  // allocation instead of guessing that the architecture maximum is available.
  const allocations=loaded.map(row=>obj(row.config)?num(row.config.context_length):undefined).filter((n):n is number=>n!==undefined);
  const maximum=num(raw.max_context_length,raw.context_length,raw.context_window);
  const allocated=num(raw.loaded_context_length,raw.n_ctx,raw.max_model_len,...(allocations.length?[Math.min(...allocations)]:[]),top.context_length);
  const maxInputTokens=num(raw.max_input_tokens);
  const maxOutputTokens=num(top.max_completion_tokens,raw.max_output_tokens,raw.max_completion_tokens,raw.max_tokens);
  const local=adapter==='lmstudio'||adapter==='llamacpp';
  const window=Math.min(allocated??(local?4096:maximum??maxInputTokens??4096),maximum??Infinity);
  const toolSupport=support(raw.supports_tools,caps.tools,caps.function_calling,caps.trained_for_tool_use,parameters?parameters.includes('tools'):undefined);
  return {provider:p.providerId||'custom',model:p.model,adapter,window,source:allocated?'server-metadata':!local&&(maximum||maxInputTokens)?'provider-metadata':'fallback',modelMaximum:maximum,allocatedWindow:allocated,maxInputTokens,maxOutputTokens,
    toolSupport,imageSupport:support(raw.supports_vision,caps.vision,caps.input_image,caps.image_input,modalities?modalities.includes('image'):undefined),audioSupport:support(caps.audio_input,modalities?modalities.includes('audio'):undefined),thinkingSupport:support(caps.thinking,caps.reasoning,obj(caps.reasoning)&&Array.isArray(caps.reasoning.allowed_options)?caps.reasoning.allowed_options.some(v=>v!=='off'):undefined,parameters?.some(v=>v==='reasoning'||v==='reasoning_effort')?true:undefined),
    adapterTools:adapter!=='anthropic',outputParameter:adapter==='openai'?'max_completion_tokens':'max_tokens',counter:adapter==='llamacpp'?'llamacpp':adapter==='anthropic'?'anthropic':undefined,
    notes:allocated||!local&&(maximum||maxInputTokens)?[]:['Размер окна не сообщён: запасной бюджет 4096; это не измерение сервера.']};
}
export async function resolveModelCapabilities(p:CapabilityParams):Promise<ModelCapabilities>{
  let adapter=p.overrides?.adapter&&p.overrides.adapter!=='auto'?p.overrides.adapter:p.protocol==='ollama'||p.providerId==='ollama'?'ollama':p.protocol==='anthropic'||p.providerId==='anthropic'?'anthropic':p.providerAdapter==='llamacpp'?'llamacpp':p.providerId==='openai'||new URL(p.endpoint).hostname==='api.openai.com'?'openai':'compatible';
  let cap:ModelCapabilities;
  if(adapter==='ollama'){
    const c=await resolveModelContext({...p,prepare:true,requestedContext:p.overrides?.ollamaNumCtx});
    cap={...c,provider:p.providerId||'custom',model:p.model,adapter,toolSupport:c.tools??'unknown',imageSupport:c.vision??'unknown',audioSupport:c.audio??'unknown',thinkingSupport:c.thinking??'unknown',adapterTools:true,outputParameter:'max_tokens',notes:c.source==='fallback'?['Выделение Ollama неизвестно: запасной бюджет 4096.']:[]};
  }else{
    const key=JSON.stringify([p.endpoint,p.model,p.apiKey,p.headers,adapter]);let saved=cache.get(key);
    const canDiscover=!!p.modelsEndpoint||/\/(?:chat\/completions|messages)\/?$/.test(new URL(p.endpoint).pathname);
    if(canDiscover&&(!saved||saved.expires<Date.now()||['lmstudio','llamacpp'].includes(saved.adapter))){
      if(saved&&adapter==='compatible')adapter=saved.adapter;
      let raw:Record<string,unknown>|undefined;
      const local=['localhost','127.0.0.1','[::1]'].includes(new URL(p.endpoint).hostname);
      if(adapter==='llamacpp'||adapter==='compatible'&&local){
        const propsURL=new URL(serviceURL(p.endpoint,'/props'));propsURL.searchParams.set('model',p.model);propsURL.searchParams.set('autoload','false');
        const props=await json(p,propsURL.href);
        if(props&&obj(props.default_generation_settings)&&num(props.default_generation_settings.n_ctx)){
          raw={n_ctx:props.default_generation_settings.n_ctx,...(typeof props.chat_template==='string'?{...(/tool_call|tools|function/.test(props.chat_template)?{supports_tools:true}:{})}:{}),...(obj(props.modalities)?{supports_vision:props.modalities.vision}:{} )};adapter='llamacpp';
        }
      }
      if(!raw&&(adapter==='lmstudio'||adapter==='compatible'&&local)){
        const data=await json(p,serviceURL(p.endpoint,'/api/v1/models'));
        const rows=data?.models;if(Array.isArray(rows)){const row=rows.find(v=>obj(v)&&(v.key===p.model||Array.isArray(v.loaded_instances)&&v.loaded_instances.some(x=>obj(x)&&x.id===p.model)));if(obj(row)){raw=row;adapter='lmstudio';}}
        if(!raw&&adapter==='lmstudio'){const data=await json(p,serviceURL(p.endpoint,'/api/v0/models'));if(Array.isArray(data?.data)){const row=data.data.find(v=>obj(v)&&v.id===p.model);if(obj(row))raw=row;}}
      }
      if(!raw){
        const url=adapter==='anthropic'?serviceURL(p.endpoint,'/v1/models/'+encodeURIComponent(p.model)):p.providerId==='polza'?serviceURL(p.endpoint,'/v1/models/'+p.model.split('/').map(encodeURIComponent).join('/')):p.modelsEndpoint||serviceURL(p.endpoint,'/v1/models');
        const data=await json(p,url);const rows=data?.data??data?.models;
        if(Array.isArray(rows)){const row=rows.find(v=>obj(v)&&(v.id===p.model||v.name===p.model));if(obj(row))raw=row;}else if(data?.id===p.model)raw=data;
      }
      saved={expires:Date.now()+(raw?300000:10000),value:raw||{},adapter};cache.set(key,saved);if(cache.size>32)cache.delete(cache.keys().next().value!);
    }
    cap=capabilitiesFromMetadata(p,saved?.adapter||adapter,saved?.value);
  }
  const o=p.overrides;if(o){
    if(num(o.contextWindow)){cap.window=Math.min(o.contextWindow!,cap.modelMaximum??Infinity,cap.allocatedWindow??Infinity);cap.source='manual';cap.notes.push('Ручное окно ограничено известным максимумом и выделением сервера.');}
    if(num(o.maxOutputTokens))cap.maxOutputTokens=Math.min(o.maxOutputTokens!,cap.maxOutputTokens??Infinity);
    if(o.tools!==undefined)cap.toolSupport=o.tools;if(o.vision!==undefined)cap.imageSupport=o.vision;if(o.audio!==undefined)cap.audioSupport=o.audio;if(o.thinking!==undefined)cap.thinkingSupport=o.thinking;
    if(o.outputParameter)cap.outputParameter=o.outputParameter;
  }
  return cap;
}
// Count complete formatted prompts only. /tokenize(JSON.stringify(messages))
// would miss the model's chat template, tool formatting and image cost.
export async function countInputTokens(p:CapabilityParams,cap:ModelCapabilities,messages:ChatMessage[],tools:ToolDefinition[],requestBody?:Record<string,unknown>):Promise<number|undefined>{
  if(cap.counter==='anthropic'&&requestBody){const d=await json(p,serviceURL(p.endpoint,'/v1/messages/count_tokens'),requestBody);return num(d?.input_tokens);}
  if(cap.counter!=='llamacpp'||messages.some(m=>typeof m.content!=='string'))return;
  const body = requestBody ?? {model:p.model,messages,...(tools.length?{tools,tool_choice:'auto'}:{})};
  const formatted = await json(p,serviceURL(p.endpoint,'/apply-template'),body,'error');
  if(typeof formatted?.prompt!=='string'||!formatted.prompt||formatted.prompt.length>4_000_000)return;
  const result = await json(p,serviceURL(p.endpoint,'/tokenize'),{content:formatted.prompt,add_special:false,parse_special:true},'error');
  const tokens = result?.tokens;
  return Array.isArray(tokens)&&tokens.length&&tokens.every(id=>Number.isSafeInteger(id)&&id>=0)?tokens.length:undefined;
}
export function resetCapabilitiesCache(){cache.clear();}
