import {useState,useMemo,useEffect,useRef} from 'react';
import {ChevronDown,Search,Check,Eye,RefreshCw,Wrench,Brain,ChevronRight} from 'lucide-react';
import {motion,AnimatePresence} from 'framer-motion';
import {filterCatalog,emptyModelFilters,purposeNames,type ModelFilters,type ProviderCatalog} from '../core/model-catalog';

interface Props {
  providers:ProviderCatalog[];activeProviderId:string;activeModel:string;
  onSelect:(providerId:string,model:string)=>void;
  filters?:ModelFilters;onFilters?:(filters:ModelFilters)=>void;onRefresh?:()=>void;
}
export function ModelSelector({providers,activeProviderId,activeModel,onSelect,filters=emptyModelFilters,onFilters,onRefresh}:Props){
  const [open,setOpen]=useState(false),[query,setQuery]=useState(''),[limit,setLimit]=useState(40);
  const [localFilters,setLocalFilters]=useState(filters);const view=onFilters?filters:localFilters;
  const update=(value:ModelFilters)=>{setLocalFilters(value);onFilters?.(value);setLimit(40);};
  const root=useRef<HTMLDivElement>(null);
  useEffect(()=>{const outside=(e:PointerEvent)=>{if(e.target instanceof Node&&!root.current?.contains(e.target))setOpen(false);};const escape=(e:KeyboardEvent)=>{if(e.key==='Escape')setOpen(false);};document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};},[]);
  const availableProviders=providers.filter(p=>p.status!=='key-required');
  const filtered=useMemo(()=>filterCatalog(providers.filter(p=>p.status!=='key-required'),query,view).sort((a,b)=>Number(b.id===activeProviderId)-Number(a.id===activeProviderId)),[providers,query,view,activeProviderId]);
  const active=providers.find(p=>p.id===activeProviderId);const selected=active?.models.find(m=>m.modelId===activeModel);
  const total=filtered.filter(p=>!view.collapsedProviders.includes(p.id)).reduce((n,p)=>n+p.models.length,0);let shown=0;
  return <div className="chatgpt-model-selector" ref={root}>
    <button className="model-selector-trigger" aria-label="Выбрать модель" aria-expanded={open} title={`${active?.name||activeProviderId} · ${activeModel}`} onClick={()=>setOpen(!open)}><span className="model-current"><span className="model-name">{activeModel||'Выберите модель'}</span><small>{active?.name||'Подключение недоступно'}</small></span>{selected?.features.vision===true&&<Eye size={13} aria-label="Анализ изображений"/>}<ChevronDown size={14}/></button>
    <AnimatePresence>{open&&<motion.div initial={{opacity:0,y:5}} animate={{opacity:1,y:0}} exit={{opacity:0}} className="model-dropdown" onClick={e=>e.stopPropagation()}>
      <div className="model-search-wrapper"><Search size={14}/><input aria-label="Поиск моделей" className="model-search-input" placeholder="Поиск модели…" value={query} onChange={e=>{setQuery(e.target.value);setLimit(40);}} autoFocus/>{onRefresh&&<button className="icon-btn" aria-label="Обновить каталог моделей" title="Обновить каталоги" onClick={onRefresh}><RefreshCw size={14}/></button>}</div>
      <details className="model-provider-filters"><summary>Провайдеры · {availableProviders.length-view.hiddenProviders.filter(id=>availableProviders.some(p=>p.id===id)).length}/{availableProviders.length}</summary><button className="text-btn" onClick={()=>update({...view,hiddenProviders:[],collapsedProviders:[]})}>Показать все провайдеры</button>{availableProviders.map(p=><label key={p.id}><input type="checkbox" checked={!view.hiddenProviders.includes(p.id)} onChange={e=>update({...view,hiddenProviders:e.target.checked?view.hiddenProviders.filter(id=>id!==p.id):[...view.hiddenProviders,p.id]})}/>{p.name}<small>{p.models.length}</small></label>)}</details>
      <label className="model-purpose-filter">Назначение<select aria-label="Назначение модели" value={view.purpose} onChange={e=>update({...view,purpose:e.target.value as ModelFilters['purpose']})}><option value="all">Все назначения</option>{Object.entries(purposeNames).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
      <p className="model-selected-summary">Выбрано: {active?.name||activeProviderId} · {activeModel}{view.hiddenProviders.includes(activeProviderId)?' · группа скрыта':''}</p>
      {(!active||active.status==='key-required')&&<p className="model-capability-note" role="status">Выбранное подключение недоступно. Добавьте его API-ключ в настройках или выберите другую модель.</p>}
      {activeModel&&active?.status==='ready'&&!selected&&<p className="model-capability-note" role="status">Выбранный ID отсутствует в последнем каталоге подключения. Сохранённая модель не изменена; при необходимости выберите доступную.</p>}
      <div className="model-list-scroll">
        {!filtered.length&&<div className="model-item empty">{availableProviders.length?'Все группы скрыты.':'Подключите провайдера в настройках или запустите Ollama.'} {availableProviders.length>0&&<button className="text-btn" onClick={()=>update({...view,hiddenProviders:[]})}>Показать все провайдеры</button>}</div>}
        {filtered.map(p=>{const collapsed=view.collapsedProviders.includes(p.id);const rows=p.models.slice(0,limit);if(!collapsed)shown+=rows.length;return <section key={p.id} className="model-group" aria-label={p.name}>
          <button className="model-group-toggle" aria-expanded={!collapsed} onClick={()=>update({...view,collapsedProviders:collapsed?view.collapsedProviders.filter(id=>id!==p.id):[...view.collapsedProviders,p.id]})}>{collapsed?<ChevronRight size={13}/>:<ChevronDown size={13}/>}<b>{p.name}</b><small>{p.models.length}</small></button>
          {!collapsed&&<><small className="model-connection-location" title={p.endpoint}>{p.location} · {p.status==='ready'?'Каталог обновлён':p.status==='loading'?'Обновление…':p.status==='offline'?'Сервер недоступен':p.status==='key-required'?'Нужен ключ':'Сохранённые ID'}</small>{p.error&&<p className="model-capability-note" role="status">{p.error}{p.updatedAt&&<> Последнее обновление: {new Date(p.updatedAt).toLocaleString()}.</>}</p>}
            {!p.models.length&&<p className="model-capability-note">{query||view.purpose!=='all'?'Нет моделей по выбранным условиям.':p.status==='ready'?'Сервер не сообщил доступных моделей.':'Подтверждённых моделей пока нет.'}</p>}
            {rows.map(m=>{const isActive=m.providerId===activeProviderId&&m.modelId===activeModel;const nonChat=m.purposes.length>0&&!m.purposes.includes('chat');return <button key={m.key} className={`model-item ${isActive?'active':''}`} disabled={nonChat||m.availability==='missing'} title={`${m.modelId}\n${p.endpoint}\nИсточник возможностей: ${m.features.source}`} onClick={()=>{onSelect(m.providerId,m.modelId);setOpen(false);setQuery('');}}>
              <span className="model-row-description"><span className="model-item-name">{m.displayName}</span>{m.displayName!==m.modelId&&<small>{m.modelId}</small>}<small>{m.developer?`${m.developer} · `:''}{m.purposes.map(c=>purposeNames[c]).join(', ')||'Возможности не определены'}{m.origin==='disk'?' · На диске; не загружена':''}{m.availability==='cached'?' · Сохранённый каталог':m.availability==='unverified'?' · Не проверена':''}</small>{nonChat&&<small>Недоступна в текстовом чате{m.purposes.includes('image')||m.purposes.includes('video')?'; генерация — в отдельном инструменте':''}</small>}</span>
              <span className="model-badges">{m.features.vision===true&&<Eye size={14} aria-label="Анализ изображений"/>}{m.features.tools===true&&<Wrench size={13} aria-label="Вызов инструментов"/>}{m.features.thinking===true&&<Brain size={13} aria-label="Поддержка мышления"/>}{isActive&&<Check size={14}/>}</span>
            </button>;})}
          </>}
        </section>;})}
        {shown<total&&<button className="text-btn model-show-more" onClick={()=>setLimit(v=>v+40)}>Показать ещё · найдено {total}</button>}
      </div>
    </motion.div>}</AnimatePresence>
  </div>;
}
