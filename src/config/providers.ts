export interface ProviderConfig {
  adapter?: 'openai' | 'anthropic' | 'ollama' | 'llamacpp' | 'polza' | 'compatible';
  publicCatalog?: boolean;
  unavailable?: boolean;
  legacyNames?:string[];
  protocol?: 'openai' | 'anthropic' | 'ollama';
  id: string;
  name: string;
  endpoint: string;
  modelsEndpoint?: string;
  requiresKey: boolean;
  isLocal: boolean;
  defaultModel: string;
  models: string[];
}

export const PROVIDERS: ProviderConfig[] = [
  {
    id: 'polza',
    adapter: 'polza', publicCatalog: true,
    name: 'Polza AI',
    endpoint: 'https://polza.ai/api/v1/chat/completions',
    modelsEndpoint: 'https://polza.ai/api/v1/models',
    requiresKey: true,
    isLocal: false,
    defaultModel: 'deepseek/deepseek-v4.1-flash',
    models: ['deepseek/deepseek-v4.1-flash', 'deepseek/deepseek-r1', 'openai/gpt-6.1-terra'],
  },
  {
    id: 'openai',
    name: 'OpenAI',
    endpoint: 'https://api.openai.com/v1/chat/completions',
    modelsEndpoint: 'https://api.openai.com/v1/models',
    requiresKey: true,
    isLocal: false,
    defaultModel: 'gpt-4o',
    models: ['gpt-4o', 'gpt-4-turbo', 'gpt-5.4', 'gpt-5.5', 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.1-terra'],
  },
  {
    id: 'anthropic',
    protocol: 'anthropic',
    modelsEndpoint: 'https://api.anthropic.com/v1/models',
    name: 'Anthropic',
    endpoint: 'https://api.anthropic.com/v1/messages',
    requiresKey: true,
    isLocal: false,
    defaultModel: 'claude-sonnet-4-5',
    models: ['claude-sonnet-4-5', 'claude-opus-4-1', 'claude-sonnet-4-6', 'claude-opus-4-6', 'claude-opus-4-7', 'claude-opus-5-5'],
  },
  {
    id: 'ollama',
    protocol: 'ollama',
    name: 'Ollama',
    legacyNames:['Ollama (Локально)'],
    endpoint: 'http://localhost:11434/v1/chat/completions',
    modelsEndpoint: 'http://localhost:11434/api/tags',
    requiresKey: false,
    isLocal: true,
    defaultModel: 'qwen2.5:14b',
    models: ['qwen2.5:14b', 'llama3.1:8b'],
  },
];

let customProviders: ProviderConfig[] = [];
export function configureProviders(value: ProviderConfig[] = []) {
  customProviders = Array.isArray(value) ? value.filter(p => p && typeof p.id === 'string' && p.id.startsWith('custom-') && typeof p.name === 'string' && Array.isArray(p.models) && /^https?:\/\//.test(p.endpoint)) : [];
}
export function allProviders() { return [...PROVIDERS,...customProviders]; }
export function getProvider(id: string): ProviderConfig {
  // Never send an orphaned selection to a different connection (and its key).
  return allProviders().find((x) => x.id === id) || { id, name: `Недоступное подключение (${id})`, endpoint: '', requiresKey: false, isLocal: false, defaultModel: '', models: [], unavailable: true };
}
