import {request} from './native';

export interface ModelContext {
  window:number;
  source:'ollama-running'|'ollama-configured'|'fallback'|'provider-metadata'|'server-metadata'|'manual';
  modelMaximum?:number;
  allocatedWindow?:number;
  configuredWindow?:number;
  tools?:boolean;
  thinking?:boolean;
  vision?:boolean;
  audio?:boolean;
  maxOutputTokens?:number;
}
const metadata=new Map<string,{expires:number;maximum?:number;configured?:number;digest?:string;features?:Partial<ModelContext>}>();
const loadAttempts=new Map<string,number>();
const positive=(value:unknown):number|undefined=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=512?value:undefined;
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
export class ModelPreparationError extends Error {constructor(message:string){super(message);this.name='ModelPreparationError';}}

// /show describes the model, /ps describes the context actually allocated by
// the running server. Architecture maximum is never treated as free VRAM.
export async function resolveModelContext(params:{endpoint:string;model:string;apiKey?:string;headers?:Record<string,string>;signal?:AbortSignal;prepare?:boolean;requestedContext?:number}):Promise<ModelContext>{
  const endpoint=new URL(params.endpoint);const origin=endpoint.origin+endpoint.pathname.replace(/\/(?:v1\/chat\/completions|api\/chat)\/?$/,'').replace(/\/$/,'');const key=JSON.stringify([origin,params.model,params.apiKey,params.headers]);
  const headers={'Content-Type':'application/json',...(params.apiKey?{Authorization:'Bearer '+params.apiKey}:{}),...params.headers};
  const signal=(ms=2000)=>params.signal?AbortSignal.any([params.signal,AbortSignal.timeout(ms)]):AbortSignal.timeout(ms);
  let info=metadata.get(key);
  if(!info||info.expires<Date.now()){
    try{
      const response=await request(origin+'/api/show',{method:'POST',headers,body:JSON.stringify({model:params.model}),signal:signal()});
      if(!response.ok)throw new Error('metadata unavailable');
      const data:unknown=await response.json();if(!object(data))throw new Error('invalid metadata');
      const maximum=object(data.model_info)?Object.entries(data.model_info).filter(([name])=>name.endsWith('.context_length')).map(([,value])=>positive(value)).find(Boolean):undefined;
      const configured=typeof data.parameters==='string'?positive(Number(data.parameters.match(/(?:^|\n)\s*num_ctx\s+(\d+)/)?.[1])):undefined;
      const caps=Array.isArray(data.capabilities)?data.capabilities:undefined;
      const features=caps?{tools:caps.includes('tools'),thinking:caps.includes('thinking'),vision:caps.includes('vision'),audio:caps.includes('audio')}:{};
      info={expires:Date.now()+300000,maximum,configured,features};metadata.set(key,info);
      if(metadata.size>24)metadata.delete(metadata.keys().next().value!);
    }catch{params.signal?.throwIfAborted();info={expires:Date.now()+10000};metadata.set(key,info);}
  }
  let allocated:number|undefined;let reachable=false;
  const currentInfo=info;
  const allocation=async(models:unknown[]):Promise<number|undefined>=>{
    const exact=models.filter(item=>object(item)&&[item.name,item.model].some(name=>name===params.model||name===params.model+':latest'));
    if(exact.length){const values=exact.filter(object).map(row=>positive(row.context_length)).filter((n):n is number=>n!==undefined);return values.length?Math.min(...values):undefined;}
    // Different tags can refer to the same model blob. Match the provider's
    // digest rather than assuming that the active display name is identical.
    if(!models.some(item=>object(item)&&typeof item.digest==='string'))return;
    if(!currentInfo.digest){try{const response=await request(origin+'/api/tags',{headers,signal:signal()});if(response.ok){const data:unknown=await response.json();if(object(data)&&Array.isArray(data.models)){const row=data.models.find(item=>object(item)&&[item.name,item.model].some(name=>name===params.model||name===params.model+':latest'));if(object(row)&&typeof row.digest==='string'&&/^[a-f0-9]{64}$/i.test(row.digest))currentInfo.digest=row.digest;}}}catch{params.signal?.throwIfAborted();}}
    const values=models.filter(object).filter(row=>currentInfo.digest&&row.digest===currentInfo.digest).map(row=>positive(row.context_length)).filter((n):n is number=>n!==undefined);
    return values.length?Math.min(...values):undefined;
  };
  try{
    // Refreshed before every request: another client may have reloaded the model.
    const response=await request(origin+'/api/ps',{headers,signal:signal()});
    if(response.ok){const data:unknown=await response.json();if(object(data)&&Array.isArray(data.models)){reachable=true;
      allocated=await allocation(data.models);
    }}
  }catch{params.signal?.throwIfAborted();}
  const requested=positive(params.requestedContext)?Math.min(params.requestedContext!,info.maximum??Infinity):undefined;
  const allocationKey=key+'\n'+(requested||'auto');
  if((requested?allocated!==requested:!allocated)&&reachable&&params.prepare&&(requested||['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname))&&Date.now()-(loadAttempts.get(allocationKey)||0)>10000){
    loadAttempts.set(allocationKey,Date.now());if(loadAttempts.size>24)loadAttempts.delete(loadAttempts.keys().next().value!);
    try{
      // Auto respects the server allocation. Only an explicit per-model setting
      // requests another num_ctx; measure the result rather than assuming VRAM.
      const warmSignal=params.signal?AbortSignal.any([params.signal,AbortSignal.timeout(120000)]):AbortSignal.timeout(120000);
      const loaded=await request(origin+'/api/chat',{method:'POST',headers,body:JSON.stringify({model:params.model,messages:[],stream:false,...(requested?{options:{num_ctx:requested}}:{})}),signal:warmSignal});
      if(!loaded.ok){let detail=(await loaded.text()).slice(0,700);try{const data=JSON.parse(detail);detail=typeof data.error==='string'?data.error:typeof data.error?.message==='string'?data.error.message:detail;}catch{}if(params.apiKey)detail=detail.replaceAll(params.apiKey,'[СКРЫТО]');throw new ModelPreparationError(`Ollama не загрузила модель (HTTP ${loaded.status}): ${detail}`);}
      await loaded.text();const response=await request(origin+'/api/ps',{headers,signal:signal()});if(response.ok){const data:unknown=await response.json();if(object(data)&&Array.isArray(data.models))allocated=await allocation(data.models);}
    }catch(error){params.signal?.throwIfAborted();if(error instanceof ModelPreparationError)throw error;throw new ModelPreparationError('Не удалось дождаться загрузки модели Ollama. Проверьте доступную память и состояние сервера; размер контекста пока не измерен.');}
  }
  const window=Math.min(allocated??info.configured??4096,info.maximum??Infinity);
  return {...info.features,window,source:allocated?'ollama-running':info.configured?'ollama-configured':'fallback',modelMaximum:info.maximum,allocatedWindow:allocated,configuredWindow:info.configured};
}
export function resetModelContextCache():void{metadata.clear();loadAttempts.clear();}
