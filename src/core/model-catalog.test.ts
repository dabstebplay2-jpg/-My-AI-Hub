import {beforeEach,describe,expect,it,vi} from 'vitest';
import {getProvider,type ProviderConfig} from '../config/providers';
import {request} from './native';
import {initialCatalog,loadCatalog,modelFromMetadata,modelKey,modelRef,cacheIdentity,connectionLocation,filterCatalog,emptyModelFilters,writeCatalogCache,readCatalogCache,migrateModelSelection,requireModelConnection,withModelOverrides} from './model-catalog';
vi.mock('./native',()=>({request:vi.fn()}));
const polza=getProvider('polza'),ollama=getProvider('ollama');
beforeEach(()=>vi.resetAllMocks());
const item=(p:ProviderConfig,id='llama3.1:8b')=>modelFromMetadata(p,{id,type:'chat'})!;
const ready=(p:ProviderConfig)=>({...initialCatalog(p),status:'ready' as const,models:[item(p)]});
describe('connection scoped model catalog',()=>{
 it('keeps identical raw IDs separate without classifying a cloud name as local',()=>{
   const cloud=item(polza),local=item(ollama);expect(cloud.key).not.toBe(local.key);expect(cloud.connectionId).toBe('polza');expect(cloud.origin).toBe('cloud');expect(local.origin).toBe('server');expect(cloud.modelId).toBe('llama3.1:8b');
 });
 it('does not normalize opaque namespaces, tags or case',()=>{expect(modelKey('custom-A','A/B:C')).not.toBe(modelKey('custom-A','a/b:c'));expect(modelKey('a','b:c')).not.toBe(modelKey('a:b','c'));});
 it('uses the selected connection rather than searching by model name',()=>{expect(requireModelConnection({connectionId:'ollama',modelId:'same'},[polza,ollama])).toBe(ollama);expect(()=>requireModelConnection({connectionId:'removed',modelId:'same'},[polza,ollama])).toThrow('не будет перенаправлена');expect(getProvider('removed').unavailable).toBe(true);});
 it('uses tags and preserves a successful empty list instead of injecting default names',async()=>{vi.mocked(request).mockResolvedValue(Response.json({models:[]}));const result=await loadCatalog(ollama,'');expect(result.status).toBe('ready');expect(result.models).toEqual([]);expect(request).toHaveBeenCalledWith('http://localhost:11434/api/tags',expect.anything());});
 it('retains a cached catalog and configuration while Ollama is unavailable',async()=>{vi.mocked(request).mockRejectedValue(new Error('offline'));const result=await loadCatalog(ollama,'',ready(ollama));expect(result.status).toBe('offline');expect(result.models[0].availability).toBe('cached');expect(ollama.endpoint).toContain('localhost');expect(initialCatalog(ollama).models).toEqual([]);});
 it('rediscovers actual local names after restart and removes stale catalog entries',async()=>{vi.mocked(request).mockResolvedValue(Response.json({models:[{name:'installed:Q4',capabilities:['completion','vision','tools']}]}));const result=await loadCatalog(ollama,'',ready(ollama));expect(result.models.map(m=>m.modelId)).toEqual(['installed:Q4']);expect(result.models[0].features.vision).toBe(true);});
 it('uses server location and not the model name or legacy local checkbox',()=>{expect(connectionLocation({...ollama,endpoint:'https://remote.test/v1/chat/completions'})).toBe('Удалённый Ollama-сервер');expect(connectionLocation({...polza,endpoint:'http://127.0.0.1:1234/v1/chat/completions'})).toBe('На этом компьютере');});
 it('uses metadata categories and never confuses image input with generation',()=>{const vision=modelFromMetadata(polza,{id:'opaque',type:'chat',architecture:{input_modalities:['text','image'],output_modalities:['text']}})!;expect(vision.features.vision).toBe(true);expect(vision.purposes).toEqual(['chat']);const video=modelFromMetadata(polza,{id:'looks-like-chat',type:'video',architecture:{output_modalities:['video']}})!;expect(video.purposes).toEqual(['video']);expect(video.features.vision).toBe('unknown');expect(item(polza,'gpt-vision-image').features.vision).toBe('unknown');});
 it('shows unknown capabilities instead of inventing unsupported features',()=>{const model=modelFromMetadata(polza,{id:'vision-video-chat'})!;expect(model.purposes).toEqual([]);expect(model.features.tools).toBe('unknown');expect(model.features.vision).toBe('unknown');expect(withModelOverrides(model,{vision:true,purposes:['chat','image']}).features.source).toBe('manual');});
 it('filters multiple connections, searches only visible groups and restores all hidden groups',()=>{const catalogs=[ready(polza),ready(ollama),ready({...polza,id:'custom-1',name:'Other'})];let f={...emptyModelFilters,hiddenProviders:['polza']};expect(filterCatalog(catalogs,'llama',f).map(p=>p.id)).toEqual(['ollama','custom-1']);f={...f,hiddenProviders:catalogs.map(p=>p.id)};expect(filterCatalog(catalogs,'',f)).toEqual([]);expect(filterCatalog(catalogs,'',emptyModelFilters)).toHaveLength(3);expect(filterCatalog(catalogs,'missing',emptyModelFilters).every(p=>p.models.length===0)).toBe(true);});
 it('persists a catalog across restarts without keys and never reuses another endpoint cache',()=>{const data=new Map<string,string>();const storage={getItem:(key:string)=>data.get(key)||null,setItem:(key:string,value:string)=>{data.set(key,value);}};writeCatalogCache(ollama,ready(ollama),storage);expect(readCatalogCache(ollama,storage).models[0]).toMatchObject({connectionId:'ollama',availability:'cached'});expect(readCatalogCache({...ollama,endpoint:'https://other.test/v1/chat/completions'},storage).models).toEqual([]);expect([...data.values()].join('')).not.toContain('apiKey');});
 it('requires a configured key even for a public catalog and never exposes cached or built-in models without it',async()=>{for(const p of [polza,getProvider('openai'),getProvider('anthropic')]){expect(initialCatalog(p).models).toEqual([]);expect(await loadCatalog(p,'',ready(p))).toMatchObject({status:'key-required',models:[]});expect(await loadCatalog(p,'   ',ready(p))).toMatchObject({status:'key-required',models:[]});}expect(request).not.toHaveBeenCalled();});
 it('does not replace an unavailable connection during migration and keeps ambiguous legacy data',()=>{expect(migrateModelSelection({connectionId:'deleted',modelId:'same'},undefined,[polza])).toEqual({ref:modelRef('deleted','same')});expect(migrateModelSelection(undefined,{provider:'Polza AI',model:'llama3.1:8b'},[polza,ollama]).ref?.connectionId).toBe('polza');expect(migrateModelSelection(undefined,{provider:'Ollama (Локально)',model:'local'},[polza,ollama]).ref?.connectionId).toBe('ollama');expect(migrateModelSelection(undefined,{provider:'Same',model:'id'},[{...polza,name:'Same'},{...ollama,name:'Same'}]).issue).toContain('не определено однозначно');});
 it('follows Anthropic cursor pagination in the same connection',async()=>{vi.mocked(request).mockResolvedValueOnce(Response.json({data:[{id:'a'}],has_more:true,last_id:'a'})).mockResolvedValueOnce(Response.json({data:[{id:'b'}],has_more:false}));const result=await loadCatalog(getProvider('anthropic'),'fixture');expect(result.models.map(m=>m.modelId)).toEqual(['a','b']);expect(String(vi.mocked(request).mock.calls[1][0])).toContain('after_id=a');});
});

it('keeps developer metadata independent from routing, even for namespaced model IDs',()=>{
 for(const id of ['anthropic/claude-opus','openai/gpt-example','ollama/qwen:Q4']){
  const m=modelFromMetadata(polza,{id,name:'Anthropic: Example',icon_provider_slug:'anthropic',type:'chat'})!;
  expect(m).toMatchObject({providerId:'polza',connectionId:'polza',modelId:id,developer:'anthropic',displayName:'Anthropic: Example',source:'api'});
  expect(m.capabilities).toBe(m.features);
 }
 expect(modelFromMetadata(polza,{id:'anthropic/claude'})!.developer).toBeUndefined();
});
it('migrates legacy catalogs without copying cross-provider entries, changing stable keys or deleting old data',()=>{
 const legacy=item(polza,'anthropic/Claude:Q4');const {providerId,displayName,capabilities,source,...old}=legacy;
 const legacyJson=JSON.stringify({[JSON.stringify([polza.id,polza.endpoint,polza.modelsEndpoint])]:{updatedAt:123,models:[{...old,favorite:true},old,{...old,connectionId:'openai'}]}});
 const data=new Map([['dabsteb-model-catalog-v1',legacyJson]]),storage={getItem:(k:string)=>data.get(k)||null,setItem:(k:string,v:string)=>{data.set(k,v);}};
 const restored=readCatalogCache(polza,storage);expect(restored.models).toHaveLength(1);expect(restored.models[0]).toMatchObject({providerId:'polza',modelId:legacy.modelId,key:legacy.key,displayName:legacy.name,source:'catalog'});
 expect(restored.updatedAt).toBe(123);expect(restored.models[0]).toHaveProperty('favorite',true);
 writeCatalogCache(polza,{...restored,status:'ready'},storage);
 expect(data.get('dabsteb-model-catalog-v1')).toBe(legacyJson);expect(readCatalogCache(polza,storage).models).toHaveLength(1);
 expect(cacheIdentity(polza)).not.toBe(cacheIdentity({...polza,protocol:'anthropic'}));
 expect(readCatalogCache({...polza,protocol:'anthropic'},storage).models).toEqual([]);
});
it('rejects ambiguous identity aliases and checks only the selected connection key',()=>{
 expect(()=>requireModelConnection({providerId:'polza',connectionId:'openai',modelId:'same'},[polza])).toThrow('неоднозначно');
 expect(migrateModelSelection({providerId:'polza',connectionId:'openai',modelId:'same'},undefined,[polza]).issue).toContain('неоднозначно');
 expect(()=>requireModelConnection({providerId:'polza',modelId:'same'},[polza],{openai:'key'})).toThrow('Polza AI');
 expect(requireModelConnection({providerId:'polza',modelId:'same'},[polza],{polza:'key'})).toBe(polza);
});

it('does not classify transcription and image endpoints as chat merely because they return text',()=>{
 const polza=getProvider('polza');expect(modelFromMetadata(polza,{id:'stt',type:'stt',architecture:{output_modalities:['text']}})!.purposes).toEqual(['audio']);expect(modelFromMetadata(polza,{id:'image',type:'image',architecture:{input_modalities:['text','image'],output_modalities:['image','text']}})!.purposes).toEqual(['image']);
});
