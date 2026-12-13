import { request } from './native';
import type { ProviderConfig } from '../config/providers';
import {serviceURL,type ModelOverrides} from './model-capabilities';

export interface ReasoningChoice { id: string; label: string; value: string | boolean }
export interface ReasoningCapability {
  providerId: string; model: string; endpoint: string; source: string; choices: ReasoningChoice[];
  adapter: 'openai' | 'polza' | 'anthropic-budget' | 'anthropic-adaptive' | 'ollama';
  defaultLabel?: string; route?: string; adaptive?: boolean; note?: string;
  minBudget?:number;maxBudget?:number;
}
export interface ReasoningRequest { capability: ReasoningCapability | null; choice: string; budget?: number }
const names: Record<string, string> = { none: 'Без размышления (Insta)', minimal: 'Минимальное', low: 'Низкое', medium: 'Среднее', high: 'Высокое', xhigh: 'Очень высокое', max: 'Максимальное' };
export function choiceLabel(value: string | boolean): string {
  return value === false ? names.none : value === true ? 'Мышление (Thinking)' : names[value] ? `${names[value]} · ${value}` : `Thinking · ${value}`;
}
const choices = (values: (string | boolean)[]): ReasoningChoice[] => [...new Set(values)].map(value => ({ id: typeof value === 'boolean' ? value ? 'on' : 'off' : value, label: choiceLabel(value), value }));
export const reasoningKey = (providerId: string, model: string) => JSON.stringify([providerId, model]);
const knownEfforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
function object(value: unknown): value is Record<string, any> { return !!value && typeof value === 'object' && !Array.isArray(value); }
const levels = (value: unknown): string[] => Array.isArray(value) ? [...new Set(value.filter((v):v is string=>typeof v==='string'&&/^[a-z][a-z0-9_-]{0,39}$/i.test(v)))].sort((a,b)=>{const x=knownEfforts.indexOf(a),y=knownEfforts.indexOf(b);return (x<0?99:x)-(y<0?99:y)||a.localeCompare(b);}) : [];

// Exact documented IDs only; no inference from a model's name or reasoning output.
export function documentedCapability(provider: ProviderConfig, model: string): ReasoningCapability | null {
  const base = { providerId: provider.id, endpoint: provider.endpoint, model };
  if (provider.id === 'openai'||provider.adapter==='openai') {
    const table: Record<string, string[]> = {
      'gpt-5': ['minimal', 'low', 'medium', 'high'], 'gpt-5-mini': ['minimal', 'low', 'medium', 'high'], 'gpt-5-nano': ['minimal', 'low', 'medium', 'high'],
      'gpt-5.1': ['none', 'low', 'medium', 'high'], 'gpt-5.1-2025-11-13': ['none', 'low', 'medium', 'high'],
      'gpt-5.2': ['none', 'low', 'medium', 'high', 'xhigh'], 'gpt-5.4': ['none', 'low', 'medium', 'high', 'xhigh'], 'gpt-5.5': ['none', 'low', 'medium', 'high', 'xhigh'],
      'gpt-6-astra': ['low', 'medium', 'high', 'xhigh', 'max'],
      'gpt-6-sol': ['none', 'low', 'medium', 'high', 'xhigh', 'max'], 'gpt-6-luna': ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
      'gpt-6.1-terra': ['none', 'low', 'medium', 'high', 'xhigh', 'max'], 'gpt-6.1-sol': ['low', 'medium', 'high', 'xhigh', 'max'],
    };
    return table[model] ? { ...base, adapter: 'openai', choices: choices(table[model]), source: 'https://developers.openai.com/api/docs/guides/reasoning', note: 'Уровни из официальной документации OpenAI; параметр reasoning_effort.' } : null;
  }
  if (provider.id === 'anthropic'||provider.adapter==='anthropic') {
    if (['claude-sonnet-4-5', 'claude-sonnet-4-5-20250929', 'claude-opus-4-1', 'claude-opus-4-1-20250805'].includes(model))
      return { ...base, adapter: 'anthropic-budget', choices: choices([false, true]), source: 'https://platform.claude.com/docs/en/build-with-claude/extended-thinking', note: 'У этой модели задаётся бюджет thinking в токенах, а не уровни low/max.' };
    const adaptive: Record<string, (string | boolean)[]> = {
      'claude-opus-4-6': [false, 'low', 'medium', 'high', 'max'], 'claude-sonnet-4-6': [false, 'low', 'medium', 'high', 'max'],
      'claude-opus-4-7': ['low', 'medium', 'high', 'xhigh', 'max'], 'claude-opus-4-8': ['low', 'medium', 'high', 'xhigh', 'max'],
      'claude-opus-5-5': ['low', 'medium', 'high', 'xhigh', 'max'],
    };
    return adaptive[model] ? { ...base, adapter: 'anthropic-adaptive', choices: choices(adaptive[model]), source: 'https://platform.claude.com/docs/en/build-with-claude/effort', note: 'Нативное адаптивное мышление и output_config.effort. Глубину на конкретной задаче выбирает модель.' } : null;
  }
  return null;
}
export function polzaCapability(provider: ProviderConfig, model: string, data: unknown): ReasoningCapability | null {
  if (!object(data) || data.id !== model || !object(data.top_provider)) return null;
  const route = data.top_provider; const caps = object(route.capabilities) ? route.capabilities : {};
  const effort = object(caps.reasoning_effort) ? caps.reasoning_effort : {};
  const toggle = object(caps.reasoning_toggle) && caps.reasoning_toggle.status === 'supported' && route.reasoning?.mandatory !== true;
  if (typeof route.name !== 'string' || !Array.isArray(route.supported_parameters) || !route.supported_parameters.includes('reasoning')) return null;
  let values: (string | boolean)[] = effort.status === 'supported' ? levels(effort.values) : [];
  if (route.reasoning?.mandatory === true) values = values.filter(value => value !== 'none');
  // Polza's documented adaptive contract exposes effort_level, not reasoning.effort.
  const adaptive = route.reasoning?.type==='adaptive'||route.reasoning?.mode==='adaptive'||['anthropic/claude-opus-4.7', 'anthropic/claude-opus-4.8', 'anthropic/claude-opus-5', 'anthropic/claude-opus-5.5', 'anthropic/claude-sonnet-5', 'anthropic/claude-sonnet-5.5', 'anthropic/claude-haiku-5.5'].includes(model);
  if (adaptive) values = values.filter(value => ['low', 'medium', 'high', 'max'].includes(String(value)));
  // Unlisted future Claude variants need an explicitly verified adapter, not a guess.
  if (model.startsWith('anthropic/') && !adaptive && !/claude-(?:opus-4\.[16]|sonnet-4\.[56]|haiku-4\.5)(?:$|-\d{8}$)/.test(model)) return null;
  if (toggle && !values.includes('none')) values.unshift(false);
  if (toggle && values.length === 1) values.push(true);
  if (!values.length) return null;
  return { providerId: provider.id, model, endpoint: provider.endpoint, adapter: 'polza', choices: choices(values), route: route.name, adaptive,
    source: 'https://polza.ai/docs/osobennosti/reasoning-tokens', defaultLabel: typeof route.reasoning?.default_effort === 'string' ? route.reasoning.default_effort : undefined,
    note: `Каталог Polza · ${route.name}. При явном выборе маршрут фиксируется, fallback отключается. Данные API, без пробной генерации.` };
}
export function ollamaCapability(provider: ProviderConfig, model: string, data: unknown): ReasoningCapability | null {
  if (!object(data) || !object(data.thinking) || !Array.isArray(data.thinking.values)) return null;
  const values = data.thinking.values.filter((value: unknown): value is string | boolean => typeof value === 'boolean' || (typeof value === 'string' && /^[a-z][a-z0-9_-]{0,39}$/i.test(value)));
  if (!values.length || values.every((value: string | boolean) => value === false)) return null;
  return { providerId: provider.id, model, endpoint: provider.endpoint, adapter: 'ollama', choices: choices(values), defaultLabel: String(data.thinking.default ?? ''), source: 'https://docs.ollama.com/capabilities/thinking', note: 'Точные значения thinking.values из локального /api/show; запрос отправляется в /api/chat.' };
}
export function manualReasoning(provider:ProviderConfig,model:string,value?:ModelOverrides['reasoning']):ReasoningCapability|null {
  if(!value)return null;
  if(!value.source.trim())throw new Error('Укажите источник ручной настройки мышления.');
  if(value.adapter==='polza'&&!value.route?.trim())throw new Error('Для явного мышления Polza укажите проверенный маршрут.');
  const values=value.values.filter(v=>typeof v==='boolean'||typeof v==='string'&&/^[a-z][a-z0-9_-]{0,39}$/i.test(v));
  if(!values.length)return null;
  return {providerId:provider.id,model,endpoint:provider.endpoint,adapter:value.adapter,choices:choices(values),route:value.route,adaptive:value.adaptive,defaultLabel:value.default,minBudget:value.minBudget,maxBudget:value.maxBudget,source:value.source,note:'Ручное переопределение для этого подключения и точного ID модели.'};
}
/** Compatible servers may advertise a concrete mechanism; a schema parameter
 * alone is not evidence of the model's allowed values. */
export function metadataReasoning(provider:ProviderConfig,model:string,data:unknown):ReasoningCapability|null {
  if(!object(data)||data.id!==model||!object(data.reasoning))return null;
  const r=data.reasoning;const adapter=r.mechanism;
  if(!['openai','ollama','anthropic-budget','anthropic-adaptive','polza'].includes(adapter))return null;
  if(!Array.isArray(r.values)||r.supported!==true)return null;
  return manualReasoning(provider,model,{adapter,values:r.values,source:'Метаданные API',default:r.default,route:r.route,adaptive:r.mode==='adaptive',minBudget:r.min_budget,maxBudget:r.max_budget});
}
export function effectiveReasoningPreference(cap:ReasoningCapability|null,preference?:{choice:string;budget?:number}):{choice:string;notice?:string} {
  const choice=preference?.choice||'auto';return choice==='auto'||cap?.choices.some(c=>c.id===choice)?{choice}:{choice:'auto',notice:`Сохранённый режим «${choice}» не подтверждён для этого подключения. Используется Авто; исходная настройка сохранена.`};
}
export async function discoverReasoning(provider: ProviderConfig, model: string, apiKey: string, signal: AbortSignal): Promise<ReasoningCapability | null> {
  if(provider.unavailable)return null;
  const ollama = provider.id === 'ollama' || provider.protocol === 'ollama' || provider.adapter==='ollama';
  const polza=provider.id==='polza'||provider.adapter==='polza';
  const documented=documentedCapability(provider,model);if(documented&&!polza&&!ollama)return documented;
  if(!polza&&!ollama&&!provider.modelsEndpoint)return null;
  const url = polza ? (provider.modelsEndpoint||serviceURL(provider.endpoint,'/v1/models')).replace(/\/$/,'')+'/'+model.split('/').map(encodeURIComponent).join('/') : ollama?serviceURL(provider.endpoint,'/api/show'):provider.modelsEndpoint!;
  const response = await request(url, { ...(ollama ? { method: 'POST', body: JSON.stringify({ model }) } : {}),
    headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) }, signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
  if (!response.ok) throw new Error(`Не удалось получить настройки мышления: HTTP ${response.status}`);
  const data: unknown = await response.json();
  if(polza)return polzaCapability(provider,model,data);
  if(ollama)return ollamaCapability(provider,model,data);
  const rows=object(data)?data.data??data.models:undefined;
  return metadataReasoning(provider,model,Array.isArray(rows)?rows.find(row=>object(row)&&row.id===model):data);
}
export function reasoningBody(endpoint: string, model: string, config?: ReasoningRequest,providerId?:string): Record<string, unknown> {
  if (!config || config.choice === 'auto') return {};
  const cap = config.capability;
  if (!cap || cap.model !== model || cap.endpoint !== endpoint || providerId!==undefined&&cap.providerId!==providerId) throw new Error('Настройка мышления ещё не подтверждена для этой модели и подключения. Выберите «Авто» или обновите возможности.');
  const selected = cap.choices.find(choice => choice.id === config.choice);
  if (!selected) throw new Error('Этот режим мышления недоступен у выбранной модели. Выберите доступный режим.');
  const value = selected.value;
  if (cap.adapter === 'openai') return { reasoning_effort: value };
  if (cap.adapter === 'ollama') return { think: value };
  if (cap.adapter === 'anthropic-budget') {
    const budget = config.budget ?? 4096;
    if (value !== false && (!Number.isInteger(budget) || budget < (cap.minBudget??1024) || budget > (cap.maxBudget??24_000))) throw new Error(`Бюджет мышления должен быть целым числом от ${cap.minBudget??1024} до ${cap.maxBudget??24000} токенов.`);
    return { thinking: value === false ? { type: 'disabled' } : { type: 'enabled', budget_tokens: budget }, max_tokens: value === false ? 8192 : Math.max(8192, budget + 4096) };
  }
  if (cap.adapter === 'anthropic-adaptive') return value === false ? { thinking: { type: 'disabled' } } : { thinking: { type: 'adaptive' }, output_config: { effort: value }, max_tokens: 32_000 };
  const reasoning = value === false ? { enabled: false } : value === true ? { enabled: true } : cap.adaptive ? { type: 'adaptive', effort_level: value } : { effort: value };
  return { reasoning, provider: { only: [cap.route], allow_fallbacks: false } };
}
export class ReasoningRejectedError extends Error {
  constructor(status:number,detail:string,config:ReasoningRequest){super(`HTTP ${status}: провайдер отклонил режим мышления «${config.choice}». ${detail} Обновите возможности и выберите допустимый режим (${config.capability?.choices.map(c=>c.id).join(', ')||'Авто'}). Повтор с другим уровнем автоматически не выполняется.`);this.name='ReasoningRejectedError';}
}
