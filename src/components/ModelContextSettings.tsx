import {useState} from 'react';
import {allProviders} from '../config/providers';
import {capabilityKey,type ModelOverrides,type ModelAdapter} from '../core/model-capabilities';
import type {AppSettings} from '../core/types';
import {ReasoningOverrideEditor} from './ReasoningOverrideEditor';
import {purposeNames,type ModelPurpose} from '../core/model-catalog';

export function ModelContextSettings({settings,onUpdate,providerId,model}:{settings:AppSettings;onUpdate:(partial:Partial<AppSettings>)=>void;providerId?:string;model?:string}){
  const [provider,setProvider]=useState(providerId||allProviders()[0].id);
  const [selected,setSelected]=useState(model||'');
  const key=capabilityKey(provider,selected.trim());const value=settings.modelOverrides?.[key]||{};
  const update=(partial:Partial<ModelOverrides>)=>{if(selected.trim())onUpdate({modelOverrides:{...settings.modelOverrides,[key]:{...value,...partial}}});};
  return <details><summary>Контекст и возможности модели</summary>
    <p>Авто получает доступные метаданные сервера. Неизвестное окно: 4096 токенов с запасом. Ручные значения относятся только к выбранной паре подключения и модели; известное выделение сервера остаётся верхней границей.</p>
    <label className="settings-label">Подключение<select value={provider} onChange={e=>setProvider(e.target.value)}>{allProviders().map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    <label className="settings-label">Идентификатор модели<input value={selected} onChange={e=>setSelected(e.target.value)} placeholder="Точный ID модели"/></label>
    <fieldset disabled={!selected.trim()}>
      {(allProviders().find(p=>p.id===provider)?.protocol==='ollama'||provider==='ollama'||value.adapter==='ollama')&&<label className="settings-label">Выделение контекста Ollama для этой модели (num_ctx)<input type="number" min={512} step={512} placeholder="Авто: выделение сервера" value={value.ollamaNumCtx??''} onChange={e=>{const n=Number(e.target.value);if(!e.target.value||Number.isSafeInteger(n)&&n>=512)update({ollamaNumCtx:e.target.value?n:undefined});}}/><small>Увеличение требует больше RAM/VRAM. Значение применяется только к этому подключению и модели; приложение проверит фактическое выделение сервера. «Контекстное окно» ниже ограничивает бюджет запроса.</small></label>}
      <label className="settings-label">Адаптер метаданных<select value={value.adapter||'auto'} onChange={e=>update({adapter:e.target.value as ModelAdapter})}>{['auto','ollama','lmstudio','llamacpp','openai','anthropic','compatible'].map(v=><option key={v} value={v}>{v}</option>)}</select></label>
      {([['contextWindow','Контекстное окно'],['maxOutputTokens','Максимум генерируемых токенов (включая мышление)']] as const).map(([field,label])=><label className="settings-label" key={field}>{label}<input type="number" min={1} step={1} placeholder="Авто" value={value[field]??''} onChange={e=>{const n=Number(e.target.value);if(!e.target.value||Number.isSafeInteger(n)&&n>0)update({[field]:e.target.value?n:undefined});}}/></label>)}
      {([['tools','Tool Calling'],['vision','Анализ входящих изображений (Vision)'],['audio','Аудио на входе'],['video','Видео на входе'],['structured','Структурированные ответы'],['thinking','Reasoning / Thinking']] as const).map(([field,label])=><label className="settings-label" key={field}>{label}<select value={value[field]===undefined?'auto':String(value[field])} onChange={e=>update({[field]:e.target.value==='auto'?undefined:e.target.value==='true'})}><option value="auto">Авто</option><option value="true">Поддерживается · вручную</option><option value="false">Не поддерживается · вручную</option></select></label>)}
      <details><summary>Назначения модели · ручное подтверждение</summary>{Object.entries(purposeNames).filter(([id])=>id!=='unknown').map(([id,label])=><label className="settings-label" key={id}><span><input type="checkbox" checked={value.purposes?.includes(id as ModelPurpose)||false} onChange={e=>update({purposes:e.target.checked?[...(value.purposes||[]),id as ModelPurpose]:(value.purposes||[]).filter(p=>p!==id)})}/>{label}</span></label>)}<button className="text-btn" onClick={()=>update({purposes:undefined})}>Назначения из API</button></details>
      <ReasoningOverrideEditor key={key} providerId={provider} model={selected.trim()} value={value.reasoning} onChange={reasoning=>update({reasoning})}/>
      <label className="settings-label">Параметр лимита ответа<select value={value.outputParameter||'auto'} onChange={e=>update({outputParameter:e.target.value==='auto'?undefined:e.target.value as ModelOverrides['outputParameter']})}><option value="auto">Авто</option><option value="max_tokens">max_tokens</option><option value="max_completion_tokens">max_completion_tokens</option></select></label>
      <button className="text-btn" onClick={()=>{const next={...settings.modelOverrides};delete next[key];onUpdate({modelOverrides:next});}}>Сбросить переопределения модели</button>
    </fieldset>
  </details>;
}
