import type {ProviderConfig} from '../config/providers';
import {request} from './native';
import {serviceURL, type ModelOverrides, type Support} from './model-capabilities';

export interface ModelRef { providerId: string; modelId: string; /** Legacy alias for existing workspaces. */ connectionId: string }
type SavedModelRef = ModelRef | {connectionId: string; modelId: string; providerId?: string} | {providerId: string; modelId: string; connectionId?: string};
export const modelRef = (providerId:string,modelId:string):ModelRef => ({providerId,connectionId:providerId,modelId});
/** Raw IDs are opaque: never strip namespaces, tags, case, or quantization. */
export const modelKey = (connectionId: string, modelId: string) => JSON.stringify([connectionId, modelId]);
export type ModelPurpose = 'chat'|'image'|'video'|'audio'|'embedding'|'specialized';
export const purposeNames: Record<ModelPurpose|'unknown',string> = {chat:'Текст и чат',image:'Генерация изображений',video:'Генерация видео',audio:'Аудио и речь',embedding:'Эмбеддинги',specialized:'Специализированные',unknown:'Не определено'};
export interface ModelFeatures {
  text: Support; vision: Support; audio: Support; video: Support; tools: Support; structured: Support; thinking: Support;
  source: 'provider-metadata'|'adapter-documentation'|'manual'|'unknown';
}
export interface CatalogModel extends ModelRef {
  displayName: string; capabilities: ModelFeatures; source: 'api'|'catalog';
  key: string; name: string; developer?: string; purposes: ModelPurpose[];
  features: ModelFeatures; endpoints: string[];
  origin: 'server'|'disk'|'cloud'|'configured'; availability: 'available'|'cached'|'unverified'|'missing';
}
export interface ProviderCatalog {
  id: string; name: string; endpoint: string; location: string;
  status: 'loading'|'ready'|'offline'|'key-required'|'configured'; error?: string; updatedAt?: number; models: CatalogModel[];
}
export interface ModelFilters { hiddenProviders: string[]; collapsedProviders: string[]; purpose: ModelPurpose|'all'|'unknown' }
export const emptyModelFilters: ModelFilters = {hiddenProviders:[],collapsedProviders:[],purpose:'all'};
const obj = (v: unknown): v is Record<string,unknown> => !!v && typeof v==='object' && !Array.isArray(v);
const strings = (v: unknown): string[] => Array.isArray(v) ? v.filter((s):s is string=>typeof s==='string') : [];
const support = (v: unknown): Support => typeof v==='boolean'?v:obj(v)&&typeof v.supported==='boolean'?v.supported:obj(v)&&v.status==='supported'?true:obj(v)&&v.status==='unsupported'?false:'unknown';
export function connectionLocation(p: ProviderConfig): string {
  try { const host=new URL(p.endpoint).hostname.toLowerCase();return ['localhost','127.0.0.1','[::1]'].includes(host)?'На этом компьютере':p.protocol==='ollama'?'Удалённый Ollama-сервер':p.isLocal?'Сервер в сети':'Облачное подключение'; } catch { return 'Адрес не настроен'; }
}
export function catalogEndpoint(p: ProviderConfig): string|undefined {
  return p.modelsEndpoint || (p.protocol==='ollama'||p.id==='ollama'?serviceURL(p.endpoint,'/api/tags'):undefined);
}
export function llamaCppEndpoints(address: string): Pick<ProviderConfig, 'endpoint' | 'modelsEndpoint'> {
  const url = URL.parse(address.trim());
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
    url.search || url.hash || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('Укажите локальный HTTP(S) адрес llama-server без учётных данных, параметров и фрагмента.');
  }
  const base = url.pathname.replace(/\/+$/, '').replace(/\/v1(?:\/chat\/completions)?$/, '') + '/v1';
  url.pathname = base + '/chat/completions';
  const endpoint = url.href;
  url.pathname = base + '/models';
  return { endpoint, modelsEndpoint: url.href };
}
export function connectionConfigured(p:ProviderConfig,key=''):boolean {
  return !p.unavailable && !!p.endpoint && (!p.requiresKey || !!key.trim());
}
export function modelFromMetadata(p: ProviderConfig, raw: Record<string,unknown>, verified=true): CatalogModel|undefined {
  const id=raw.id??raw.model??raw.key??raw.name;if(typeof id!=='string'||!id.trim())return;
  const architecture=obj(raw.architecture)?raw.architecture:{};
  const input=Array.isArray(architecture.input_modalities)?strings(architecture.input_modalities):Array.isArray(raw.input_modalities)?strings(raw.input_modalities):undefined;
  const output=Array.isArray(architecture.output_modalities)?strings(architecture.output_modalities):Array.isArray(raw.output_modalities)?strings(raw.output_modalities):undefined;
  const top=obj(raw.top_provider)?raw.top_provider:{};const caps={...(obj(raw.capabilities)?raw.capabilities:{}),...(obj(top.capabilities)?top.capabilities:{})};
  const native=Array.isArray(raw.capabilities)?strings(raw.capabilities):undefined;
  const modality=(kind:string):Support=>input?input.includes(kind):'unknown';
  const feature=(names:string[],fallback:Support='unknown'):Support=>{for(const n of names){const value=support(caps[n]);if(value!=='unknown')return value;}return fallback;};
  const features:ModelFeatures={text:modality('text'),vision:feature(['input_image','image_input','vision'],typeof raw.supports_vision==='boolean'?raw.supports_vision:native?native.includes('vision'):modality('image')),audio:feature(['audio_input'],native?native.includes('audio'):modality('audio')),video:feature(['video_input'],modality('video')),tools:feature(['tools','function_calling','trained_for_tool_use'],typeof raw.supports_tools==='boolean'?raw.supports_tools:native?native.includes('tools'):'unknown'),structured:feature(['json_schema_strict','structured_outputs','json_object']),thinking:feature(['thinking','reasoning','reasoning_effort'],native?native.includes('thinking'):'unknown'),source:verified?'provider-metadata':'unknown'};
  const types:Record<string,ModelPurpose>={chat:'chat',llm:'chat',completion:'chat',image:'image',image_generation:'image',video:'video',video_generation:'video',audio:'audio',music:'audio',speech:'audio',tts:'audio',stt:'audio',embedding:'embedding',embeddings:'embedding',reranker:'specialized',rerank:'specialized',classification:'specialized'};
  const purposes=new Set<ModelPurpose>();const type=typeof raw.type==='string'?raw.type:undefined;if(type&&types[type])purposes.add(types[type]);
  // Text returned by STT/image APIs can be a transcript or revised prompt;
  // that does not make the operation a chat endpoint.
  if(output?.includes('text')&&(!type||types[type]==='chat')||native?.includes('completion'))purposes.add('chat');
  if(output?.includes('image'))purposes.add('image');if(output?.includes('video'))purposes.add('video');if(output?.includes('audio'))purposes.add('audio');if(native?.includes('embedding'))purposes.add('embedding');
  if(features.text==='unknown'&&purposes.has('chat'))features.text=true;
  const ollama=p.protocol==='ollama'||p.id==='ollama';
  const origin:CatalogModel['origin']=!verified?'configured':ollama?'server':raw.state==='not-loaded'||raw.state==='downloaded'||Array.isArray(raw.loaded_instances)&&raw.loaded_instances.length===0?'disk':p.isLocal||connectionLocation(p)==='На этом компьютере'?'server':'cloud';
  const developer=typeof raw.developer==='string'?raw.developer:typeof raw.icon_provider_slug==='string'?raw.icon_provider_slug:undefined;
  const displayName=typeof raw.display_name==='string'?raw.display_name:typeof raw.name==='string'?raw.name:id;
  return {...modelRef(p.id,id),key:modelKey(p.id,id),displayName,name:displayName,developer,purposes:[...purposes],capabilities:features,features,source:verified?'api':'catalog',endpoints:strings(raw.endpoints),origin,availability:verified?'available':'unverified'};
}
export function withModelOverrides(model:CatalogModel,o?:ModelOverrides):CatalogModel {
  if(!o)return model;
  const manual=[o.vision,o.tools,o.audio,o.video,o.structured,o.thinking].some(v=>v!==undefined);
  const features={...model.features,...(o.vision!==undefined?{vision:o.vision}:{}),...(o.tools!==undefined?{tools:o.tools}:{}),...(o.audio!==undefined?{audio:o.audio}:{}),...(o.video!==undefined?{video:o.video}:{}),...(o.structured!==undefined?{structured:o.structured}:{}),...(o.thinking!==undefined?{thinking:o.thinking}:{}),source:manual?'manual' as const:model.features.source};
  return {...model,purposes:o.purposes??model.purposes,features,capabilities:features};
}
export function initialCatalog(p:ProviderConfig):ProviderCatalog {
  // A configured model is not proof it is installed or reachable.
  // Built-in examples describe setup defaults, not a discovered catalog.
  const models=(p.id.startsWith('custom-')&&p.protocol!=='ollama'?p.models:[]).flatMap(id=>modelFromMetadata(p,{id},false)||[]);
  return {id:p.id,name:p.name,endpoint:p.endpoint,location:connectionLocation(p),status:'loading',models};
}
export async function loadCatalog(p:ProviderConfig,key:string,previous?:ProviderCatalog,signal?:AbortSignal):Promise<ProviderCatalog> {
  const base={...initialCatalog(p),...(previous?.id===p.id&&previous.endpoint===p.endpoint?{models:previous.models,updatedAt:previous.updatedAt}: {})};
  if(!connectionConfigured(p,key))return {...base,status:'key-required',models:[],error:'Добавьте API-ключ для подключения моделей.'};
  const url=catalogEndpoint(p);
  if(!url)return {...base,status:'configured',error:'Каталог API не настроен. Сохранённые ID не проверены.'};
  try {
    const headers:Record<string,string>=p.protocol==='anthropic'?{'x-api-key':key,'anthropic-version':'2023-06-01'}:key?{Authorization:'Bearer '+key}:{};
    let next:string|undefined=url;const rows:unknown[]=[];const visited=new Set<string>();
    do {if(visited.has(next))throw new Error('API повторяет страницу каталога');visited.add(next);
      const res=await request(next,{headers,redirect:p.adapter==='llamacpp'?'error':undefined,signal:signal?AbortSignal.any([signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000)});
      if(!res.ok)throw new Error(`HTTP ${res.status}`);const data:unknown=await res.json();
      if(!obj(data)||!Array.isArray(data.data)&&!Array.isArray(data.models))throw new Error('API вернул неизвестный формат каталога');
      rows.push(...(Array.isArray(data.data)?data.data:data.models as unknown[]));
      // Anthropic's documented cursor pagination; no guessed extra API calls.
      if(p.protocol==='anthropic'&&data.has_more===true&&typeof data.last_id==='string'){const cursor=new URL(url);cursor.searchParams.set('after_id',data.last_id);next=cursor.href;}else next=undefined;
    }while(next);
    const models=[...new Map(rows.filter(obj).flatMap(row=>{const m=modelFromMetadata(p,row);return m?[[m.key,m] as const]:[];})).values()];
    return {...base,status:'ready',models,updatedAt:Date.now()};
  }catch(error){signal?.throwIfAborted();let message=error instanceof Error?error.message:String(error);if(key)message=message.replaceAll(key,'[СКРЫТО]');return {...base,status:'offline',error:`Не удалось обновить каталог: ${message}`,models:base.models.map(m=>({...m,source:'catalog',availability:m.availability==='unverified'?'unverified':'cached'}))};}
}
export function filterCatalog(catalogs:ProviderCatalog[],query:string,filters:ModelFilters):ProviderCatalog[] {
  const q=query.trim().toLocaleLowerCase();return catalogs.filter(p=>!filters.hiddenProviders.includes(p.id)).map(p=>({...p,models:p.models.filter(m=>(filters.purpose==='all'||filters.purpose==='unknown'&&!m.purposes.length||m.purposes.includes(filters.purpose as ModelPurpose))&&[m.modelId,m.name,m.developer||''].some(v=>v.toLocaleLowerCase().includes(q)))}));
}
export function requireModelConnection(ref:SavedModelRef,connections:ProviderConfig[],apiKeys?:Record<string,string>):ProviderConfig {
  if(ref.providerId&&ref.connectionId&&ref.providerId!==ref.connectionId)throw new Error('Подключение модели указано неоднозначно. Выберите модель заново.');
  const p=connections.find(p=>p.id===(ref.providerId??ref.connectionId));if(!p||p.unavailable)throw new Error('Сохранённое подключение недоступно. Выберите нужного провайдера; модель не будет перенаправлена автоматически.');
  if(apiKeys&&!connectionConfigured(p,apiKeys[p.id]))throw new Error(`Добавьте API-ключ ${p.name} в настройках.`);
  if(!ref.modelId.trim())throw new Error('Выберите модель этого подключения.');return p;
}
/** Request identity comes exclusively from the selected connection. */
export function modelRequest(ref:SavedModelRef,connections:ProviderConfig[],apiKeys:Record<string,string>){
  const p=requireModelConnection(ref,connections);
  return {providerId:p.id,model:ref.modelId,endpoint:p.endpoint,modelsEndpoint:p.modelsEndpoint,protocol:p.protocol,providerAdapter:p.adapter,apiKey:apiKeys[p.id]||''};
}
export function migrateModelSelection(ref:unknown,last:{provider:string;model:string;connectionId?:string;providerId?:string}|undefined,connections:ProviderConfig[]):{ref?:ModelRef;issue?:string} {
  if(obj(ref)&&typeof ref.modelId==='string'){
    if(typeof ref.providerId==='string'&&typeof ref.connectionId==='string'&&ref.providerId!==ref.connectionId)return {issue:'Подключение сохранённой модели указано неоднозначно. Выберите подключение перед отправкой.'};
    const id=typeof ref.providerId==='string'?ref.providerId:ref.connectionId;
    if(typeof id==='string')return {ref:modelRef(id,ref.modelId)};
  }
  if(!last)return {};
  if(last.providerId||last.connectionId)return migrateModelSelection({...last,modelId:last.model},undefined,connections);
  const matches=connections.filter(p=>p.name===last.provider||p.legacyNames?.includes(last.provider));
  if(matches.length===1)return {ref:modelRef(matches[0].id,last.model)};
  return {issue:`Подключение старого чата «${last.provider}» не определено однозначно. Выберите подключение перед отправкой. Сохранённая модель: ${last.model}.`};
}
const LEGACY_CACHE_KEY='dabsteb-model-catalog-v1';
const CACHE_KEY='dabsteb-model-catalog-v2';
function legacyCacheIdentity(p:ProviderConfig){return JSON.stringify([p.id,p.endpoint,catalogEndpoint(p)]);}
export function cacheIdentity(p:ProviderConfig){return JSON.stringify([p.id,p.endpoint,catalogEndpoint(p),p.protocol,p.adapter]);}
export function readCatalogCache(p:ProviderConfig,storage:Pick<Storage,'getItem'>=localStorage):ProviderCatalog {
  const base=initialCatalog(p);try{
    const all=JSON.parse(storage.getItem(CACHE_KEY)||'{}') as Record<string,unknown>;
    const legacy=JSON.parse(storage.getItem(LEGACY_CACHE_KEY)||'{}') as Record<string,unknown>;
    const oldIdentity=legacyCacheIdentity(p);
    // After migration, an edited protocol/adapter must not resurrect v1 data.
    const migrated=Object.keys(all||{}).some(key=>{try{return JSON.stringify(JSON.parse(key).slice(0,3))===oldIdentity;}catch{return false;}});
    const saved=all?.[cacheIdentity(p)]??(!migrated?legacy?.[oldIdentity]:undefined);
    if(!obj(saved)||!Array.isArray(saved.models))return base;
    // Rebuild identity from the owning connection; never trust cached cross-links.
    const models=[...saved.models.filter(obj).flatMap(raw=>{
      if((raw.providerId??raw.connectionId)!==p.id||raw.connectionId!==undefined&&raw.connectionId!==p.id||typeof raw.modelId!=='string'||!raw.modelId.trim())return [];
      const fallback=modelFromMetadata(p,{id:raw.modelId},false)!;
      const meta=obj(raw.capabilities)?raw.capabilities:obj(raw.features)?raw.features:{};
      const features={...fallback.features,...Object.fromEntries(['text','vision','audio','video','tools','structured','thinking'].map(k=>[k,support(meta[k])])),source:['provider-metadata','adapter-documentation','manual','unknown'].includes(String(meta.source))?meta.source:'unknown'} as ModelFeatures;
      const displayName=typeof raw.displayName==='string'?raw.displayName:typeof raw.name==='string'?raw.name:raw.modelId;
      const model:CatalogModel={...raw,...fallback,displayName,name:displayName,developer:typeof raw.developer==='string'?raw.developer:undefined,purposes:strings(raw.purposes).filter(v=>v in purposeNames&&v!=='unknown') as ModelPurpose[],endpoints:strings(raw.endpoints),features,capabilities:features,source:'catalog',origin:['server','disk','cloud','configured'].includes(String(raw.origin))?raw.origin as CatalogModel['origin']:fallback.origin,availability:raw.availability==='unverified'?'unverified':'cached'};
      return [[model.key,model] as const];
    }).reduce((all,[key,model])=>all.set(key,{...all.get(key),...model}),new Map<string,CatalogModel>()).values()];
    return {...base,models,updatedAt:typeof saved.updatedAt==='number'?saved.updatedAt:undefined};
  }catch{return base;}
}
export function writeCatalogCache(p:ProviderConfig,catalog:ProviderCatalog,storage:Pick<Storage,'getItem'|'setItem'>=localStorage){
  if(catalog.status!=='ready')return;try{const value=JSON.parse(storage.getItem(CACHE_KEY)||'{}');storage.setItem(CACHE_KEY,JSON.stringify({...value,[cacheIdentity(p)]:{models:catalog.models,updatedAt:catalog.updatedAt}}));}catch{/* A cache failure must not erase configuration or interrupt chat. */}
}
