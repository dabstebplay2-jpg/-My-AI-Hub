import { readDir, readTextFile, stat } from '@tauri-apps/plugin-fs';
import { join } from '@tauri-apps/api/path';
import { request, resolveFilePath, safeWebUrl } from './native';
import { errorMessage, type AppSettings, type Source, type ToolName } from './types';
import { cleanSearchIntent, isSafeSource, relevantSources } from './search-policy';
import {runHttpTool,type HttpTool} from './custom-tools';
import {calculate} from './calculator';
import {DEFAULT_SEARXNG_URL,searchSearxng} from './search-transport';
import {makeBudget,reservePaidRequest,searchMedia} from './research/providers';
import {defaultSearchOptions} from './research/types';
import {relevantExcerpts} from './research/excerpts';
import {readPublicPage} from './research/reader';
import {fallbackPlan} from './research/planner';
import {runResearch,researchContext} from './research/runtime';

export interface ToolArgs {
  image_search:{queries:string[]};
  video_search:{queries:string[]};
  calculate: {expression:string};
  read_webpage: {url:string;focus?:string;readOptions?:{fetcher:import('./research/public-network').PublicFetcher}};
  web_search: { queries: string[]; intent?: string; mode?:import('./research/types').ResearchMode; history?:import('./providers/openai-compatible').ChatMessage[]; researchOptions?:Pick<import('./research/runtime').ResearchOptions,'model'|'onUpdate'|'refresh'|'maxRequests'|'task'|'requestText'> };
  read_file: { path: string };
  create_file: { path: string; content: string };
  list_files: { path: string };
  local_search: { query: string; path?: string };
}
export interface ToolResult { text: string; sources: Source[]; ok: boolean; diagnostics?: string[]; research?:import('./research/types').ResearchReport; media?:import('./research/types').MediaItem[];document?:import('./research/types').WebDocument }
type SearchSettings = Pick<AppSettings, 'apiKeys' | 'searchProvider' | 'customSearch' | 'customLocalSearch' | 'searchOptions'>;
type Row = Record<string, unknown>;
const TEXT_EXTENSIONS = /\.(txt|md|mdx|json|jsonl|js|jsx|ts|tsx|html|css|scss|py|csv|rs|toml|yaml|yml|xml|log|sh|sql|ini|env)$/i;
const MAX_FILE_SIZE = 1024 * 1024;
const MAX_TEXT = 40_000;

function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.filter((r): r is Row => !!r && typeof r === 'object') : [];
}
function string(value: unknown): string { return typeof value === 'string' ? value : ''; }
function plain(value: unknown): string { return string(value).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(); }

export function canonicalUrl(value: string): string | null {
  const safe = safeWebUrl(value);
  if (!safe) return null;
  const url = new URL(safe);
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_|fbclid$|gclid$)/i.test(key)) url.searchParams.delete(key);
  }
  url.searchParams.sort();
  url.pathname = url.pathname.replace(/\/+$/, '') || '/';
  return url.href;
}

export function normalizeSources(results: Row[], limit = 40): Source[] {
  const sources = new Map<string, Source>();
  for (const item of results) {
    const url = canonicalUrl(string(item.url) || string(item.link));
    if (!url || sources.has(url)) continue;
    const source = { title: plain(item.title) || new URL(url).hostname, url,
      snippet: plain(item.content || item.description || item.snippet).slice(0, 1200) };
    if (!isSafeSource(source)) continue;
    sources.set(url, source);
    if (sources.size === limit) break;
  }
  return [...sources.values()];
}

async function searchWith(provider: string, query: string, settings: SearchSettings, signal: AbortSignal, engineFailures:(message:string)=>void): Promise<Row[]> {
  let url: string;
  let options: RequestInit = {};
  const key = settings.apiKeys[provider];
  switch (provider) {
    case 'searxng': return searchSearxng(settings.apiKeys.searxng || DEFAULT_SEARXNG_URL, query,
      { categories: 'general', engines: 'google,bing,duckduckgo,wikipedia' }, signal, engineFailures);
    case 'tavily':
      url = 'https://api.tavily.com/search';
      options = { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ query, max_results: 10, include_raw_content: false, safe_search: true }) };
      break;
    case 'brave':
      url = 'https://api.search.brave.com/res/v1/web/search?' + new URLSearchParams({ q: query, count: '10', safesearch: 'strict' });
      options = { headers: { 'X-Subscription-Token': key } };
      break;
    case 'serper':
      url = 'https://google.serper.dev/search';
      options = { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-KEY': key }, body: JSON.stringify({ q: query, num: 10 }) };
      break;
    case 'purili': url = 'https://puri.li/api/search?' + new URLSearchParams({ q: query }); break;
    case 'duckduckgo': url = 'https://html.duckduckgo.com/html/?' + new URLSearchParams({ q: query, kp: '1' }); break;
    default: throw new Error('Неизвестный провайдер поиска');
  }
  if (['tavily', 'brave', 'serper'].includes(provider) && !key) throw new Error('API-ключ не задан');
  const response = await request(url, { ...options, signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (provider === 'duckduckgo') {
    const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
    return [...doc.querySelectorAll('.result')].map(result => {
      const link = result.querySelector<HTMLAnchorElement>('.result__a');
      let href = link?.getAttribute('href') || '';
      try {
        const resolved = new URL(href, 'https://duckduckgo.com');
        href = resolved.searchParams.get('uddg') || resolved.href;
      } catch { href = ''; }
      return { url: href, title: link?.textContent || '', content: result.querySelector('.result__snippet')?.textContent || '' };
    });
  }
  const data = await response.json() as Row;
  if (!data || typeof data !== 'object') throw new Error('Некорректный ответ провайдера');
  if (provider === 'brave') return rows((data.web as Row | undefined)?.results);
  return rows(provider === 'serper' ? data.organic : data.results);
}

export const SEARCH_PROVIDER_TIMEOUT = 5000;

async function providerDeadline<T>(operation: (signal: AbortSignal) => Promise<T>, parent: AbortSignal): Promise<T> {
  parent.throwIfAborted();
  const controller = new AbortController();
  const signal = AbortSignal.any([parent, controller.signal]);
  const timer = setTimeout(() => controller.abort(new DOMException('Превышен лимит 5 секунд', 'TimeoutError')), SEARCH_PROVIDER_TIMEOUT);
  let cancel: () => void = () => {};
  try {
    // The deadline covers both headers and the entire response body, even if a transport ignores abort.
    return await new Promise<T>((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
      operation(signal).then(resolve, reject);
    });
  } finally {
    clearTimeout(timer); signal.removeEventListener('abort', cancel); controller.abort();
  }
}

export async function webSearch(queries: string[], settings: SearchSettings, signal?: AbortSignal, intent?: string): Promise<ToolResult> {
  signal?.throwIfAborted();
  const uniqueQueries = [...new Set(queries.map(cleanSearchIntent).filter(Boolean))].slice(0, 5);
  if (!uniqueQueries.length) return { ok: false, sources: [], text: 'Укажите тему для поиска.' };
  const providers = settings.searchProvider === 'auto'
    ? [...(settings.customSearch?.enabled?['custom']:[]),'searxng', 'purili', ...['tavily', 'brave', 'serper'].filter(p => settings.apiKeys[p]), 'duckduckgo']
    : [settings.searchProvider];
  const diagnostics = new Set<string>();
  const budget=makeBudget('fast',settings.searchOptions?.paidRequestLimit??defaultSearchOptions.paidRequestLimit);
  const exhausted='Достигнут лимит платных поисковых запросов.';
  let localSearchUnavailable = false;
  const used = new Set<string>();
  const overall = signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000);
  const results = await Promise.allSettled(uniqueQueries.map(async query => {
    for (const provider of providers) {
      overall.throwIfAborted();
      if(!reservePaidRequest(provider,budget)){
        diagnostics.add(exhausted);
        continue;
      }
      try {
        const batch = await providerDeadline(async deadline => provider==='custom' ? rows(await runHttpTool(settings.customSearch as HttpTool,query,deadline)) : searchWith(provider, query, settings, deadline,message=>diagnostics.add(message)), overall);
        const normalized = relevantSources(normalizeSources(batch, 200), [query], intent || query);
        if (normalized.length) { used.add(provider); return normalized; }
        diagnostics.add(`${provider}: нет подходящих источников`);
      } catch (error) {
        overall.throwIfAborted();
        diagnostics.add(`${provider}: ${errorMessage(error)}`);
        if (provider === 'searxng' && /fetch|sending request|connect|ECONNREFUSED|ENOTFOUND|offline/i.test(errorMessage(error))) {
          try {
            const url = new URL(settings.apiKeys.searxng || DEFAULT_SEARXNG_URL);
            if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
              localSearchUnavailable = true;
              diagnostics.add('Локальный SearXNG недоступен. Проверьте, что Docker Desktop и контейнер SearXNG запущены.');
            }
          } catch { /* Invalid addresses retain the original diagnostic. */ }
        }
      }
    }
    return [];
  }));
  signal?.throwIfAborted();
  const sources = relevantSources(normalizeSources(results.flatMap(result => result.status === 'fulfilled' ? result.value.map(s => ({ ...s, content: s.snippet })) : []), 200), uniqueQueries, intent || uniqueQueries[0]);
  const warnings = [...diagnostics].join('; ');
  if(!sources.length&&diagnostics.has(exhausted))return {ok:false,sources:[],text:'Поиск не удался. '+exhausted,diagnostics:[...diagnostics]};
  if (!sources.length) return { ok: false, sources: [], text: 'Поиск не удался. Не удалось получить подходящие источники по вашему запросу.' + (localSearchUnavailable ? '\n\nЛокальный SearXNG недоступен. Запустите Docker Desktop и контейнер SearXNG или настройте другой поисковый провайдер.' : ''), diagnostics: [...diagnostics] };
  const text = sources.map((source, i) => `[${i + 1}] ${source.title}\n${source.url}\n${source.snippet}`).join('\n\n');
  return { ok: true, sources, text: `Провайдеры: ${[...used].join(', ')}. Источников: ${sources.length}; запросов: ${uniqueQueries.length}.\n${warnings ? `Замечания: ${warnings}\n` : ''}\n${text}` };
}

async function searchLocalFiles(root: string, query: string, signal?: AbortSignal): Promise<string> {
  if (!query.trim()) throw new Error('Укажите текст для поиска.');
  const matches: string[] = [];
  let visited = 0;
  let skipped = 0;
  let limited = false;
  const needle = query.toLocaleLowerCase();
  async function walk(directory: string, depth: number): Promise<void> {
    signal?.throwIfAborted();
    if (depth > 6 || visited >= 2000 || matches.length >= 40) { limited = true; return; }
    let entries;
    try { entries = await readDir(directory); } catch (error) {
      if (depth === 0) throw error;
      skipped++; return;
    }
    for (const entry of entries) {
      signal?.throwIfAborted();
      if (visited >= 2000 || matches.length >= 40) { limited = true; break; }
      visited++;
      if (entry.isSymlink || ['node_modules', '.git', 'target', 'dist'].includes(entry.name)) { skipped++; continue; }
      const path = await join(directory, entry.name);
      if (entry.isDirectory) await walk(path, depth + 1);
      else if (entry.isFile && TEXT_EXTENSIONS.test(entry.name)) {
        try {
          if ((await stat(path)).size > MAX_FILE_SIZE) { skipped++; continue; }
          const content = await readTextFile(path);
          const lines = content.split(/\r?\n/);
          const line = lines.findIndex(value => value.toLocaleLowerCase().includes(needle));
          if (line >= 0) matches.push(`${path}:${line + 1}\n${lines[line].trim().slice(0, 300)}`);
        } catch { skipped++; }
      }
    }
  }
  await walk(root, 0);
  return `${matches.length ? `Найдено файлов: ${matches.length}.\n\n${matches.join('\n\n')}` : 'Совпадений в текстовых файлах не найдено.'}\n\nПроверено записей: ${visited}. Пропущено: ${skipped}.${limited ? ' Достигнут предел обхода (глубина 6, 2000 записей, 40 совпадений).' : ''}`;
}

export async function executeTool<T extends ToolName>(tool: T, args: ToolArgs[T], directory: string | null,
  settings: SearchSettings, signal?: AbortSignal): Promise<ToolResult> {
  try {
    signal?.throwIfAborted();
    if (tool === 'web_search') {
      const search = args as ToolArgs['web_search'];
      if(search.mode){const report=await runResearch({question:search.intent||search.queries[0]||'',queries:search.queries,history:search.history,mode:search.mode,settings:settings as AppSettings,signal:signal||AbortSignal.timeout(90000),...search.researchOptions});return {ok:report.sources.length>0,text:researchContext(report,search.researchOptions?.model?.protocol==='ollama'||search.researchOptions?.model?.providerId==='ollama'),sources:report.sources,research:report};}
      return await webSearch(search.queries, settings, signal, search.intent);
    }
    if(tool==='image_search'||tool==='video_search'){
      const queries=(args as ToolArgs['image_search']).queries;const plan=fallbackPlan(queries[0]||'');plan.queries=queries.slice(0,3);
      const media=await searchMedia(plan,tool==='image_search'?'image':'video',settings as AppSettings,'smart',makeBudget('smart',settings.searchOptions?.paidRequestLimit??defaultSearchOptions.paidRequestLimit),signal||AbortSignal.timeout(30000));
      return {ok:media.length>0,text:media.length?JSON.stringify(media):'Тематические материалы не найдены или доступные поисковые API не поддерживают этот вид поиска.',media,sources:[...new Map(media.map(item=>[item.sourceUrl,{url:item.sourceUrl,title:item.title,snippet:item.author||''}])).values()]};
    }
    if(tool==='local_search'&&settings.customLocalSearch?.enabled){
      const result=await runHttpTool(settings.customLocalSearch,(args as ToolArgs['local_search']).query,signal);
      return {ok:true,text:'Результат локального индекса '+settings.customLocalSearch.name+':\n'+JSON.stringify(result).slice(0,MAX_TEXT),sources:[]};
    }
    if(tool==='calculate')return {ok:true,text:`${(args as ToolArgs['calculate']).expression} = ${calculate((args as ToolArgs['calculate']).expression)}`,sources:[]};
    if(tool==='read_webpage'){
      const read=args as ToolArgs['read_webpage'];const document=await readPublicPage(read.url,{signal,pages:read.focus?1:2,...read.readOptions});
      if(document.status!=='read')return {ok:false,text:document.error||'Страница не прочитана.',sources:[],document};
      const excerpt=relevantExcerpts([document.text,...document.tables].join('\n\n'),(args as ToolArgs['read_webpage']).focus||'',6500);
      return {ok:true,text:`Прочитана страница ${document.url}\nЗаголовок: ${document.title}\nАвтор: ${document.author||'не указан'}\nДата: ${document.publishedAt||'не установлена'}\nСтраниц: ${document.pages}\n\n${excerpt}`,sources:[{url:document.url,title:document.title,snippet:excerpt.slice(0,500),publishedAt:document.publishedAt,author:document.author}],document};
    }
    if(tool==='create_file')throw new Error('Создание файла требует нативного разрешения. Используйте подтверждённое действие чата или рабочего пространства.');
    if(tool==='read_file'&&/https?:\/\//i.test((args as ToolArgs['read_file']).path))throw new Error('Веб-адрес нельзя читать как локальный файл. Для страницы нужен read_webpage.');
    const path = await resolveFilePath((args as { path?: string }).path || '', directory);
    signal?.throwIfAborted();
    let text: string;
    switch (tool) {
      case 'read_file': {
        if ((await stat(path)).size > MAX_FILE_SIZE) throw new Error('Файл больше 1 МБ. Прикрепите его для анализа.');
        const content = await readTextFile(path);
        text = `${path}\n\n${content.slice(0, MAX_TEXT)}${content.length > MAX_TEXT ? '\n[Текст обрезан до 40 000 символов]' : ''}`;
        break;
      }
      case 'list_files': {
        const entries = await readDir(path);
        text = `${path}\n\n${entries.slice(0, 500).map(e => `${e.isDirectory ? '📁' : '📄'} ${e.name}`).join('\n') || 'Папка пуста.'}${entries.length > 500 ? '\n[Показаны первые 500 записей]' : ''}`;
        break;
      }
      case 'local_search': text = await searchLocalFiles(path, (args as ToolArgs['local_search']).query, signal); break;
      default: throw new Error('Инструмент не поддерживается.');
    }
    signal?.throwIfAborted();
    return { ok: true, text, sources: [] };
  } catch (error) {
    signal?.throwIfAborted();
    return { ok: false, text: `Ошибка ${tool}: ${errorMessage(error)}`, sources: [] };
  }
}
