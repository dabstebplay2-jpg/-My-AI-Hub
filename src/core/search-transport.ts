import { isTauri, request, safeWebUrl } from './native';

const SEARCH_RESPONSE_BYTES = 2_000_000;
export const DEFAULT_SEARXNG_URL='http://127.0.0.1:6080';

export async function readSearchText(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  try {
    if (Number(response.headers.get('content-length')) > SEARCH_RESPONSE_BYTES) {
      throw new Error('Ответ поиска превышает 2 МБ');
    }
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > SEARCH_RESPONSE_BYTES) throw new Error('Ответ поиска превышает 2 МБ');
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function searchSearxng(
  baseUrl: string, query: string, parameters: Record<string, string>, signal: AbortSignal,
  engineFailures?:(message:string)=>void,
): Promise<Record<string, unknown>[]> {
  const safe = safeWebUrl(baseUrl);
  if (!safe) throw new Error('Некорректный адрес SearXNG');
  const url = new URL(safe);
  // Docker on Windows commonly exposes the service on IPv4 loopback only.
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/search$/, '') + '/search';
  url.hash = '';
  url.search = new URLSearchParams({
    ...parameters, q: query, format: 'json', safesearch: '2', language: /[а-яё]/iu.test(query) ? 'ru' : 'en',
  }).toString();
  const options={signal,redirect:'error' as const,headers:{Accept:'application/json'}};
  const localDefault=url.protocol==='http:'&&url.hostname==='127.0.0.1'&&url.pathname==='/search'&&['6080','8080'].includes(url.port);
  const response = await request(url, options).catch(error=>{
    signal.throwIfAborted();
    if(!isTauri()||!localDefault)throw error;
    const alternate=new URL(url);
    alternate.port=url.port==='8080'?'6080':'8080';
    return request(alternate,options);
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`HTTP ${response.status}`);
  }
  const text = await readSearchText(response);
  signal.throwIfAborted();
  const data = JSON.parse(text);
  if (!Array.isArray(data?.results)) throw new Error('SearXNG вернул неизвестный формат выдачи');
  if(Array.isArray(data.unresponsive_engines)){
    const engines=data.unresponsive_engines.slice(0,20).flatMap((entry:unknown)=>
      Array.isArray(entry)&&typeof entry[0]==='string'?[entry[0].replace(/[\x00-\x1f]/gu,' ').slice(0,65)]:[]);
    if(engines.length)engineFailures?.('Не ответили отдельные движки SearXNG: '+[...new Set(engines)].join(', ')+'.');
  }
  return data.results.filter((item: unknown) => !!item && typeof item === 'object' && !Array.isArray(item));
}
