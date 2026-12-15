import type { Attachment, ChatMessage } from './providers/openai-compatible';
import type { CodingSession } from './coding';
import type { ProviderConfig } from '../config/providers';
import type { MemoryItem } from './memory';
import type { HttpTool } from './custom-tools';
import type {ResearchMode,ResearchReport,SearchOptions} from './research/types';

export interface Source {
  title: string;
  url: string;
  snippet: string;
  favicon?: string;
  publishedAt?:string;
  author?:string;
}

export type SearchProvider = 'auto' | 'searxng' | 'tavily' | 'brave' | 'serper' | 'purili' | 'duckduckgo';
export type ToolName = 'web_search' | 'read_file' | 'create_file' | 'list_files' | 'local_search' | 'read_webpage' | 'calculate' | 'image_search' | 'video_search';

export interface AppSettings {
  modelCatalogVersion?:1;
  modelFilters?:import('./model-catalog').ModelFilters;
  responseDepth?:import('./response-policy').ResponseDepth;
  modelOverrides?:Record<string,import('./model-capabilities').ModelOverrides>;
  agentMaxRounds?:number;
  autoOpenWorkPanel?:boolean;
  dynamicUIEnabled?:boolean;
  searchOptions?:Partial<SearchOptions>;
  terminalEnabled?:boolean;
  customProviders?: ProviderConfig[];
  customTools?: HttpTool[];
  customSearch?: HttpTool;
  customLocalSearch?: HttpTool;
  memoryEnabled?: boolean;
  theme: 'dark' | 'light' | 'system';
  reduceMotion?:boolean;
  accentColor: string;
  uiDensity: 'comfortable' | 'compact';
  globalInstructions: string;
  responseInstructions?: string;
  apiKeys: Record<string, string>;
  searchProvider: SearchProvider;
  enabledTools: Record<ToolName, boolean>;
  reasoningPreferences?: Record<string, { choice: string; budget?: number }>;
}

export interface ActivityStep {
  kind: 'thought' | 'action' | 'observation';
  text: string;
}

export interface ChatSession {
  legacySourceId?: string;
  modelSelection?:import('./model-catalog').ModelRef;
  modelSelectionIssue?:string;
  executions?:Record<number,import('./execution').ExecutionRun>;
  dynamicValues?:Record<string,Record<string,string|number|boolean>>;
  artifactVersions?:Record<string,{content:string;timestamp:number}[]>;
  media?:Record<number,string[]>;
  pythonFiles?:Record<number,import('./coding').PythonFile[]>;
  researchMode?:ResearchMode;
  research?:Record<number,ResearchReport>;
  goal?: string;
  mode?: 'chat'|'goal'|'plan';
  id: string;
  title: string;
  messages: ChatMessage[];
  reasonings: Record<number, string>;
  attachments: Record<number, Attachment[]>;
  fileContents: Record<number, string>;
  sources: Record<number, Source[]>;
  steps: Record<number, ActivityStep[]>;
  searchModes: Record<number, boolean | 'auto' | 'on' | 'off'>;
  toolContexts: Record<number, string>;
  pinned: boolean;
  archived: boolean;
  projectId: string | null;
  style: AnswerStyle;
  parent?: { chatId: string; messageIndex: number };
  artifactEdits: Record<string, string>;
  generationModels: Record<number, { provider: string; model: string; reasoning?: string;providerId?:string;connectionId?:string }>;
  updatedAt: number;
}

export interface AppState {
  memories?: MemoryItem[];
  providerId: string;
  model: string;
  chats: Record<string, ChatSession>;
  activeChatId: string | null;
  projects: Record<string, Project>;
  activeProjectId: string | null;
}

export type AnswerStyle = 'balanced' | 'concise' | 'detailed' | 'coder' | 'teacher';
export const DEFAULT_RESPONSE_INSTRUCTIONS = [
  'Отвечай на языке пользователя. Начни с прямого ответа и доведи мысль до законченного результата.',
  'Оформляй ответ подходящим Markdown: короткие абзацы, смысловые заголовки для длинных ответов, списки для перечислений и шагов, настоящие Markdown-таблицы для сравнений. Не превращай простой ответ в отчёт.',
  'Таблицу делай компактной и удобной на узком экране: обычно 2–4 столбца, ясные заголовки, одна мысль в ячейке. Не заменяй таблицу маркером «[Таблица]» и не делай её, если она ухудшит чтение.',
  'Добавляй 0–3 уместных эмодзи только как визуальные ориентиры; не ставь эмодзи в каждой строке и не украшай ими технический текст.',
  'Ссылки на источники ставь рядом с утверждениями, которые они подтверждают. Используй только проверенные ссылки и доступные материалы.',
  'В исследовательском ответе сначала дай вывод, объедини совпадающие факты, отдели подтверждённое от предварительного и назови конкретные пробелы.',
  'Отфильтровывай повторы, оглавления, навигацию, рекламные фразы и вводные предложения сайтов. Не подменяй ответ сырыми выдержками, списком найденных страниц или технической диагностикой.',
  'Если часть источников или инструментов недоступна, используй успешные результаты и ответь на подтверждённую часть. Не превращай частичный сбой в отказ от всего ответа.',
  'Когда лимит ответа мал, сокращай и завершай главные пункты запроса, не начинай перечень, который не успеешь закончить. Избегай повторов и общих вступлений.',
].join('\n');
export const MAX_BACKUP_BYTES = 200 * 1024 * 1024;
export interface ProjectDocument { id: string; name: string; text: string }
export interface Project {
  id: string; name: string; instructions: string; directory: string | null;
  documents: ProjectDocument[]; updatedAt: number;
  coding?: CodingSession;
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system', accentColor: '#dd794e', uiDensity: 'comfortable', globalInstructions: '', responseInstructions: DEFAULT_RESPONSE_INSTRUCTIONS,
  apiKeys: { searxng: 'http://localhost:6080' }, searchProvider: 'auto',
  enabledTools: { web_search: true, read_file: true, create_file: true, list_files: true, local_search: true, read_webpage:true, calculate:true,image_search:true,video_search:true },
};

export function errorMessage(error: unknown): string {
  if(error instanceof Error)return error.message;
  if(typeof error==='string')return error;
  if(error&&typeof error==='object'){const value=error as Record<string,unknown>;if(typeof value.message==='string')return value.message;if(typeof value.error==='string')return value.error;if(value.error&&value.error!==error)return errorMessage(value.error);}
  return error===undefined?'Причина ошибки не сообщена.':String(error);
}
