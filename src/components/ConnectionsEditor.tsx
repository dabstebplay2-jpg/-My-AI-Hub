import { useEffect, useRef, useState } from 'react';
import type { AppSettings } from '../core/types';
import type { ProviderConfig } from '../config/providers';
import type { HttpTool } from '../core/custom-tools';
import { llamaCppEndpoints, loadCatalog } from '../core/model-catalog';

export function ConnectionsEditor({settings,onUpdate}:{settings:AppSettings;onUpdate:(value:Partial<AppSettings>)=>void}) {
 const [kind,setKind]=useState<'model'|'search'|'tool'>('model');
 const [parameters,setParameters]=useState('{}'),[requiresKey,setRequiresKey]=useState(true);
 const [editing,setEditing]=useState<string|null>(null);
 const [name,setName]=useState(''),[endpoint,setEndpoint]=useState(''),[models,setModels]=useState(''),[model,setModel]=useState(''),[key,setKey]=useState('');
 const [protocol,setProtocol]=useState<'openai'|'anthropic'|'ollama'>('openai'),[local,setLocal]=useState(false),[method,setMethod]=useState<'GET'|'POST'>('GET');
 const [adapter,setAdapter]=useState<ProviderConfig['adapter']>('compatible');
 const [path,setPath]=useState('results'),[field,setField]=useState('q'),[header,setHeader]=useState('Authorization'),[prefix,setPrefix]=useState('Bearer '),[error,setError]=useState('');
 const [discovered, setDiscovered] = useState<string[]>([]);
 const [discovering, setDiscovering] = useState(false);
 const discovery = useRef<AbortController | null>(null);
 const llama = kind === 'model' && adapter === 'llamacpp';
 useEffect(() => () => discovery.current?.abort(), []);

 function clearDiscovery() {
   discovery.current?.abort();
   discovery.current = null;
   setDiscovered([]);
   setDiscovering(false);
   setError('');
 }
 function reset(){clearDiscovery();setEditing(null);setName('');setEndpoint('');setModels('');setModel('');setKey('');setLocal(false);setProtocol('openai');setAdapter('compatible');setRequiresKey(true);setParameters('{}');}
 function editModel(p:ProviderConfig){clearDiscovery();setKind('model');setEditing(p.id);setName(p.name);setEndpoint(p.endpoint);setModels(p.modelsEndpoint||'');setModel(p.defaultModel);setKey('');setLocal(p.isLocal);setProtocol(p.protocol||'openai');setAdapter(p.adapter||'compatible');setRequiresKey(p.requiresKey);}
 function editTool(t:HttpTool,type:'search'|'tool'){clearDiscovery();setKind(type);setEditing(t.id);setName(t.name);setEndpoint(t.endpoint);setKey('');setLocal(!!t.local);setMethod(t.method);setParameters(JSON.stringify(t.parameters||{},null,2));setPath(t.responsePath);setField(t.queryField);setHeader(t.keyHeader||'Authorization');setPrefix(t.prefix??'Bearer ');}

 async function discoverLlamaModels() {
   clearDiscovery();
   const controller = new AbortController();
   discovery.current = controller;
   setDiscovering(true);
   try {
     const urls=llamaCppEndpoints(endpoint);
     const previous=settings.customProviders?.find(p=>p.id===editing&&p.endpoint===urls.endpoint&&p.modelsEndpoint===urls.modelsEndpoint);
     const catalog = await loadCatalog({
       ...urls, id: editing || 'custom-llama-discovery', name: name.trim() || 'llama.cpp',
       protocol: 'openai', adapter: 'llamacpp', isLocal: true, requiresKey, defaultModel: '', models: [],
     }, key.trim()||(previous?settings.apiKeys[previous.id]||'':''), undefined, controller.signal);
     if (controller.signal.aborted) return;
     if (catalog.status !== 'ready') throw new Error(catalog.error || 'Каталог моделей недоступен.');
     const ids = catalog.models.map(item => item.modelId);
     setDiscovered(ids);
     if (ids.length) setModel(previous => previous.trim() || ids[0]);
     else setError('Сервер не вернул модели. Можно указать ID вручную.');
   } catch (reason) {
     if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
   } finally {
     if (discovery.current === controller) {
       discovery.current = null;
       setDiscovering(false);
     }
   }
 }
 function save(){try{
   const validUrl=(value:string)=>{const url=new URL(value);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('Нужен HTTP/HTTPS URL без логина и пароля');return url.href;};
   const url=validUrl(endpoint);if(!name.trim())throw new Error('Введите название');const id=editing||'custom-'+crypto.randomUUID();
   if(kind==='model'){
     if(!model.trim())throw new Error('Укажите начальную модель');
     const old=settings.customProviders?.find(p=>p.id===id);
     const urls = llama ? llamaCppEndpoints(endpoint) : {endpoint:url,modelsEndpoint:models.trim()?validUrl(models.trim()):undefined};
     const p:ProviderConfig={id,name:name.trim(),...urls,protocol,adapter,requiresKey,isLocal:local,defaultModel:model.trim(),models:[...new Set([model.trim(),...(old?.models||[])])]};
     const same=old?.endpoint===p.endpoint&&old.modelsEndpoint===p.modelsEndpoint&&(old.protocol||'openai')===p.protocol;
     const credential=key.trim()||(same?settings.apiKeys[id]||'':'');
     if(old&&requiresKey&&!same&&!credential)throw new Error('Введи API-ключ для нового адреса подключения.');
     onUpdate({customProviders:[...(settings.customProviders||[]).filter(p=>p.id!==id),p],apiKeys:{...settings.apiKeys,[id]:credential}});
   } else {
     const old=kind==='search'?(local?settings.customLocalSearch:settings.customSearch):settings.customTools?.find(t=>t.id===id);
     const parsed:unknown=JSON.parse(parameters||'{}');if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error('Параметры должны быть объектом JSON');
     const credential=key.trim()||(old?.endpoint===url&&(old.keyHeader||'Authorization')===(header||'Authorization')?old.key||'':'');
     const t:HttpTool={parameters:parsed as Record<string,unknown>,id,name:name.trim(),endpoint:url,method,enabled:old?.enabled??true,queryField:field,responsePath:path,key:credential,keyHeader:header,prefix,local};
     if(kind==='search')onUpdate({customSearch:local?(settings.customSearch?.id===id?undefined:settings.customSearch):t,customLocalSearch:local?t:(settings.customLocalSearch?.id===id?undefined:settings.customLocalSearch)});else onUpdate({customTools:[...(settings.customTools||[]).filter(t=>t.id!==id),t]});
   }
   reset();
 }catch(e){setError(e instanceof Error?e.message:String(e));}}
 return <section className="connections-editor"><h3>Свои подключения</h3>
 <div className="code-presets">{(['model','search','tool'] as const).map(v=><button key={v} className="secondary-btn" aria-pressed={kind===v} onClick={()=>{reset();setKind(v);}}>{v==='model'?'ИИ-провайдер':v==='search'?'Поисковый API':'HTTP-инструмент'}</button>)}<button className="secondary-btn" onClick={()=>{reset();setKind('model');setLocal(true);setRequiresKey(false);setProtocol('ollama');setEndpoint('http://localhost:11434/v1/chat/completions');setModels('http://localhost:11434/api/tags');}}>Локальная модель</button><button className="secondary-btn" onClick={()=>{reset();setKind('search');setLocal(true);setEndpoint('http://localhost:8080/search');}}>Локальный поиск</button></div>
 <label className="settings-label">Название<input value={name} onChange={e=>setName(e.target.value)}/></label>
 <button className="secondary-btn" onClick={()=>{reset();setKind('model');setLocal(true);setRequiresKey(false);setAdapter('llamacpp');setName('llama.cpp');setEndpoint('http://127.0.0.1:8080');}}>Подключить llama.cpp</button>
 <label className="settings-label">{llama?'Адрес llama-server':'Endpoint'}<input value={endpoint} onChange={e=>{if(llama)clearDiscovery();setEndpoint(e.target.value);}} placeholder={llama?'http://127.0.0.1:8080':kind==='model'?'https://host/v1/chat/completions':'http://localhost:6080/search'}/></label>
 {!llama&&<label><input type="checkbox" checked={local} onChange={e=>{setLocal(e.target.checked);setRequiresKey(!e.target.checked);}}/>Локальный сервер</label>}
 {kind==='model'?<>
   <label><input type="checkbox" checked={requiresKey} onChange={e=>{if(llama)clearDiscovery();setRequiresKey(e.target.checked);}}/>Требуется API-ключ</label>
   {!llama&&<>
   <label className="settings-label">Протокол<select value={protocol} onChange={e=>{const next=e.target.value as typeof protocol;setProtocol(next);setAdapter(next==='openai'?'compatible':next);}}><option value="openai">OpenAI compatible (LM Studio, vLLM и другие)</option><option value="anthropic">Anthropic Messages</option><option value="ollama">Ollama</option></select></label>
   <label className="settings-label">URL списка моделей<input value={models} onChange={e=>setModels(e.target.value)} placeholder="http://localhost:1234/v1/models"/></label>
   <label className="settings-label">Адаптер параметров мышления<select value={adapter} onChange={e=>{const next=e.target.value as ProviderConfig['adapter'];setAdapter(next);setProtocol(next==='anthropic'?'anthropic':next==='ollama'?'ollama':'openai');}}><option value="compatible">Авто / метаданные совместимого API</option><option value="polza">Polza AI</option><option value="openai">Прямой OpenAI</option><option value="anthropic">Прямой Anthropic</option><option value="ollama">Ollama</option></select></label>
   </>}
   <label className="settings-label">Начальная модель<input value={model} onChange={e=>setModel(e.target.value)}/></label>
 </>:<>
   <label className="settings-label">Метод<select value={method} onChange={e=>setMethod(e.target.value as 'GET'|'POST')}><option>GET</option><option>POST</option></select></label>
   <label className="settings-label">Поле запроса<input value={field} onChange={e=>setField(e.target.value)}/></label>
   <label className="settings-label">Дополнительные параметры JSON<textarea aria-label="Дополнительные параметры JSON" rows={3} value={parameters} onChange={e=>setParameters(e.target.value)} placeholder='{"format":"json","safesearch":2}'/></label>
   <label className="settings-label">Путь к результату JSON<input value={path} onChange={e=>setPath(e.target.value)} placeholder="results или web.results; пусто — весь ответ"/></label>
   <label className="settings-label">Заголовок ключа<input value={header} onChange={e=>setHeader(e.target.value)}/></label>
   <label className="settings-label">Префикс ключа<input value={prefix} onChange={e=>setPrefix(e.target.value)}/></label>
 </>}
 <label className="settings-label">API-ключ (для локального сервера можно оставить пустым)<input type="password" value={key} onChange={e=>{if(llama)clearDiscovery();setKey(e.target.value);}} autoComplete="off"/></label>
 {llama&&<div className="code-presets">
   <button className="secondary-btn" disabled={discovering} onClick={()=>void discoverLlamaModels()}>{discovering?'Проверяю сервер…':'Найти модели'}</button>
   {discovered.length>0&&<label className="settings-label">Модели сервера<select value={discovered.includes(model)?model:''} onChange={e=>{if(e.target.value)setModel(e.target.value);}}>
     <option value="" disabled>Выберите модель</option>
     {discovered.map(id=><option key={id} value={id}>{id}</option>)}
   </select></label>}
 </div>}
 {error&&<p role="alert">{error}</p>}<button className="btn-primary" onClick={save}>{editing?'Сохранить подключение':'Добавить подключение'}</button>{editing&&<button className="text-btn" onClick={reset}>Отменить редактирование</button>}
 <p className="settings-help">Ollama: endpoint http://localhost:11434/v1/chat/completions, список http://localhost:11434/api/tags, протокол Ollama. LM Studio: http://localhost:1234/v1/chat/completions и http://localhost:1234/v1/models. Поиск на диске работает через Tauri без ключа. Свой локальный индекс можно подключить как HTTP API.</p>
 <p className="settings-help">HTTP-инструмент передаёт введённый текст в указанное поле GET/POST. Поисковый API должен возвращать массив объектов с url, title, content/snippet по указанному пути JSON. В режиме «Авто» он проверяется первым. Инструмент вызывается из «+» или командой /tool ID запрос.</p>
 {(settings.customProviders||[]).map(p=><div className="project-document" key={p.id}><span>{p.isLocal?'Локальная модель: ':''}{p.name}<small>{p.endpoint}</small></span><button className="text-btn" aria-label={`Изменить ${p.name}`} onClick={()=>editModel(p)}>Изменить</button><button className="text-btn" aria-label={`Удалить ${p.name}`} onClick={()=>{const apiKeys={...settings.apiKeys};delete apiKeys[p.id];onUpdate({customProviders:settings.customProviders!.filter(v=>v.id!==p.id),apiKeys});if(editing===p.id)reset();}}>Удалить</button></div>)}
 {(settings.customTools||[]).map(t=><div className="project-document" key={t.id}><label><input type="checkbox" checked={t.enabled} onChange={e=>onUpdate({customTools:settings.customTools!.map(v=>v.id===t.id?{...v,enabled:e.target.checked}:v)})}/>{t.name}</label><button className="text-btn" aria-label={`Изменить ${t.name}`} onClick={()=>editTool(t,'tool')}>Изменить</button><button className="text-btn" aria-label={`Удалить ${t.name}`} onClick={()=>onUpdate({customTools:settings.customTools!.filter(v=>v.id!==t.id)})}>Удалить</button></div>)}
 {settings.customSearch&&<div className="project-document"><label><input type="checkbox" checked={settings.customSearch.enabled} onChange={e=>onUpdate({customSearch:{...settings.customSearch!,enabled:e.target.checked}})}/>Свой поиск: {settings.customSearch.name}</label><button className="text-btn" aria-label={`Изменить ${settings.customSearch.name}`} onClick={()=>editTool(settings.customSearch!,'search')}>Изменить</button><button className="text-btn" onClick={()=>onUpdate({customSearch:undefined})}>Удалить поиск</button></div>}
 {settings.customLocalSearch&&<div className="project-document"><label><input type="checkbox" checked={settings.customLocalSearch.enabled} onChange={e=>onUpdate({customLocalSearch:{...settings.customLocalSearch!,enabled:e.target.checked}})}/>Локальный индекс: {settings.customLocalSearch.name}</label><button className="text-btn" aria-label={`Изменить ${settings.customLocalSearch.name}`} onClick={()=>editTool(settings.customLocalSearch!,'search')}>Изменить</button><button className="text-btn" onClick={()=>onUpdate({customLocalSearch:undefined})}>Удалить локальный поиск</button></div>}
 </section>;
}
