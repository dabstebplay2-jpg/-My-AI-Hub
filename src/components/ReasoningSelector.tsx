import { useEffect, useState, useRef } from 'react';
import type { ProviderConfig } from '../config/providers';
import { discoverReasoning, reasoningKey,manualReasoning,effectiveReasoningPreference, type ReasoningCapability, type ReasoningRequest } from '../core/reasoning';
import type {ModelOverrides} from '../core/model-capabilities';

export interface ReasoningState {key?:string;cap:ReasoningCapability|null;loading:boolean;error:string;config:ReasoningRequest;notice?:string;refresh:()=>void}
export function useReasoning(provider: ProviderConfig, model: string, apiKey: string, preference: { choice: string; budget?: number } | undefined,override?:ModelOverrides['reasoning']):ReasoningState {
  const key = JSON.stringify([reasoningKey(provider.id, model),provider.endpoint,provider.protocol,provider.adapter,override]);
  const [result, setResult] = useState<{ key: string; cap: ReasoningCapability | null; loading: boolean; error: string }>({ key: '', cap: null, loading: true, error: '' });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController(); setResult({ key, cap: null, loading: true, error: '' });
    void Promise.resolve().then(()=>override?manualReasoning(provider,model,override):discoverReasoning(provider, model, apiKey, controller.signal)).then(cap => { if (!controller.signal.aborted) setResult({ key, cap, loading: false, error: '' }); }).catch(error => {
      if (!controller.signal.aborted) setResult({ key, cap: null, loading: false, error: String(error) });
    });
    return () => controller.abort();
  }, [key, apiKey, revision,provider.endpoint,provider.protocol]);
  const current = result.key === key ? result : { cap: null, loading: true, error: '' };
  const effective=effectiveReasoningPreference(current.cap,preference);
  const config: ReasoningRequest = { capability: current.cap, choice:effective.choice, budget: preference?.budget ?? 4096 };
  const notice=!current.loading?effective.notice:undefined;
  return { ...current, config, notice, refresh: () => setRevision(value => value + 1) };
}
export function ReasoningSelector({ state, onChange, disabled = false }: { state: ReasoningState; onChange: (choice: string, budget?: number) => void; disabled?: boolean }) {
  const { cap, loading, error, config } = state;
  const root=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{const outside=(event:PointerEvent)=>{if(event.target instanceof Node&&!root.current?.contains(event.target)&&root.current)root.current.open=false;};const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'&&root.current)root.current.open=false;};document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};},[]);
  const invalid = config.choice !== 'auto' && !cap?.choices.some(choice => choice.id === config.choice);
  const options=[{id:'auto',label:'Авто'},...(cap?.choices||[])]; const position=Math.max(0,options.findIndex(o=>o.id===config.choice));
  return <details ref={root} className="effort-popover"><summary aria-label="Настроить мышление">{invalid?'Недоступно: '+config.choice:options[position]?.label||'Мышление'} <span>⌄</span></summary><div className="effort-panel"><strong>{options[position]?.label}</strong><input aria-label="Уровень мышления" aria-valuetext={options[position]?.label} type="range" min={0} max={Math.max(0,options.length-1)} step={1} value={position} disabled={disabled||options.length<2} onChange={e=>onChange(options[Number(e.target.value)].id,config.budget)}/><div className="effort-ticks">{options.map(o=><span key={o.id} title={o.label}>•</span>)}</div><div className="reasoning-control"><label>Мышление<select aria-label="Режим мышления" value={config.choice} disabled={disabled} onChange={event => onChange(event.target.value, config.budget)}>
    <option value="auto">Авто · {cap?.defaultLabel || 'по умолчанию API'}</option>
    {invalid && <option value={config.choice} disabled>{loading ? 'Проверяется' : 'Недоступно'}: {config.choice} · выберите Авто</option>}
    {cap?.choices.map(choice => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
  </select></label>
  {cap?.adapter === 'anthropic-budget' && config.choice === 'on' && <label>Бюджет токенов<input aria-label="Бюджет мышления" type="number" min={cap.minBudget??1024} max={cap.maxBudget??24000} step={1024} value={config.budget} disabled={disabled} onChange={event => onChange(config.choice, Number(event.target.value))}/></label>}
  <span className="reasoning-help" title={error || cap?.note || 'API не сообщает подтверждённый набор режимов для этой модели. Приложение сохраняет поведение по умолчанию.'}>{loading ? 'Проверка API…' : error ? 'Настройки API недоступны' : cap ? cap.adapter === 'anthropic-budget' ? 'Бюджет, без уровней low/max' : 'Уровни API' : 'Режимы не подтверждены'}</span>
  <button className="text-btn" title="Обновить возможности модели" aria-label="Обновить режимы мышления" disabled={disabled || loading} onClick={state.refresh}>↻</button>
  </div>{state.notice&&<p role="status" className="settings-help">{state.notice}</p>}{error&&<p role="status" className="settings-help">{error}</p>}{cap&&<small className="settings-help" title={cap.source}>{cap.note} Источник: {cap.source}</small>}</div></details>;
}
