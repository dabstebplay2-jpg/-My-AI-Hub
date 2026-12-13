import {useState} from 'react';
import type {ModelOverrides} from '../core/model-capabilities';
import {getProvider} from '../config/providers';
import {manualReasoning} from '../core/reasoning';

export function ReasoningOverrideEditor({providerId,model,value,onChange}:{providerId:string;model:string;value?:ModelOverrides['reasoning'];onChange:(value:ModelOverrides['reasoning'])=>void}){
  const [adapter,setAdapter]=useState<NonNullable<ModelOverrides['reasoning']>['adapter']>(value?.adapter||'openai');
  const [values,setValues]=useState(value?.values.map(v=>String(v)).join(', ')||'');
  const [source,setSource]=useState(value?.source||''),[route,setRoute]=useState(value?.route||'');
  const [adaptive,setAdaptive]=useState(value?.adaptive||false),[error,setError]=useState('');
  return <details><summary>Проверенная ручная настройка мышления</summary><p className="settings-help">Для API с неполными метаданными. Вводите точные значения из документации этого маршрута. Это не запускает платную проверку.</p>
    <label className="settings-label">Механизм API<select value={adapter} onChange={e=>setAdapter(e.target.value as typeof adapter)}>{['openai','polza','ollama','anthropic-budget','anthropic-adaptive'].map(v=><option key={v}>{v}</option>)}</select></label>
    <label className="settings-label">Допустимые значения через запятую<input value={values} onChange={e=>setValues(e.target.value)} placeholder="low, high, xhigh или false, true"/></label>
    <label className="settings-label">Источник подтверждения<input value={source} onChange={e=>setSource(e.target.value)} placeholder="Ссылка на документацию или результат вашей проверки"/></label>
    {adapter==='polza'&&<><label className="settings-label">Проверенный маршрут<input value={route} onChange={e=>setRoute(e.target.value)}/></label><label><input type="checkbox" checked={adaptive} onChange={e=>setAdaptive(e.target.checked)}/>Адаптивный формат reasoning.type + effort_level</label></>}
    {error&&<p role="alert">{error}</p>}
    <button className="secondary-btn" onClick={()=>{try{const items=values.split(',').map(v=>v.trim()).filter(Boolean);if(items.some(v=>! /^(?:[a-z][a-z0-9_-]{0,39})$/i.test(v))||!items.length)throw new Error('Укажите точные значения без пробелов внутри имени.');const next={adapter,values:items.map(v=>v==='true'?true:v==='false'?false:v),source:source.trim(),route:route.trim()||undefined,adaptive};manualReasoning(getProvider(providerId),model,next);onChange(next);setError('');}catch(e){setError(e instanceof Error?e.message:String(e));}}}>Сохранить проверенные режимы</button>
    {value&&<button className="text-btn" onClick={()=>onChange(undefined)}>Использовать метаданные API</button>}
  </details>;
}
