import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isTauri } from '@tauri-apps/api/core';
import { fetch as nativeFetch } from '@tauri-apps/plugin-http';
import { open, readDir, readTextFile, stat } from '@tauri-apps/plugin-fs';
import { DEFAULT_SETTINGS } from './types';
import { executeTool, normalizeSources, webSearch } from './tools';
import { safeWebUrl } from './native';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: vi.fn(() => true) }));
vi.mock('@tauri-apps/api/path', () => ({ join: vi.fn(async (...parts: string[]) => parts.join('/')), normalize: vi.fn(async path => path),downloadDir:vi.fn(async()=> 'C:/Users/Fixture/Downloads') }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@tauri-apps/plugin-fs', () => ({ open: vi.fn(), readDir: vi.fn(), readTextFile: vi.fn(), stat: vi.fn(), readFile: vi.fn(), writeTextFile: vi.fn() }));
const searxng = { ...DEFAULT_SETTINGS, searchProvider: 'searxng' as const };

beforeEach(() => { vi.resetAllMocks(); vi.mocked(isTauri).mockReturnValue(true); });
afterEach(() => vi.useRealTimers());

describe('source validation', () => {
  it('rejects invalid and executable URLs and credentials', () => {
    for (const url of ['', '#', 'bad', 'javascript:alert(1)', 'file:///c:/secret', 'data:text/html,x', 'https://user:secret@example.com']) expect(safeWebUrl(url)).toBeNull();
  });
  it('deduplicates fragments, tracking parameters and trailing slashes without losing meaningful queries', () => {
    const sources = normalizeSources([
      { title: 'a', url: 'https://example.com/page/?utm_source=test#x', content: '<b>snippet</b>' },
      { title: 'duplicate', url: 'https://example.com/page' },
      { title: 'distinct', url: 'https://example.com/page?q=1' },
      { title: 'bad', url: 'javascript:alert(1)' },
    ]);
    expect(sources).toHaveLength(2);
    expect(sources[0].snippet).toBe('snippet');
  });
});

describe('multi-query search', () => {
  it.each(['tavily','brave','serper'] as const)('does not contact %s for a direct /search with a zero paid limit', async searchProvider=>{
    const result=await executeTool('web_search',{queries:['Ollama']},null,{
      ...DEFAULT_SETTINGS,searchProvider,apiKeys:{[searchProvider]:'fixture'},searchOptions:{paidRequestLimit:0},
    });
    expect(nativeFetch).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    expect(result.text).toContain('лимит платных');
  });
  it('shares the direct paid budget across concurrent queries, including failed requests',async()=>{
    vi.mocked(nativeFetch).mockResolvedValue(new Response('',{status:503}));
    await webSearch(['Ollama tutorial','Ollama tools','Ollama API'],{
      ...DEFAULT_SETTINGS,searchProvider:'tavily',apiKeys:{tavily:'fixture'},searchOptions:{paidRequestLimit:1},
    });
    expect(nativeFetch).toHaveBeenCalledTimes(1);
  });
  it('starts requests concurrently and limits repeated domains while starting query requests concurrently', async () => {
    const releases: ((res: Response) => void)[] = [];
    vi.mocked(nativeFetch).mockImplementation(() => new Promise(resolve => releases.push(resolve)));
    const pending = webSearch(['one', 'two', 'three'], searxng);
    await vi.waitFor(() => expect(releases).toHaveLength(3));
    releases.forEach((resolve, batch) => resolve(Response.json({ results: Array.from({ length: 20 }, (_, i) => ({ url: `https://example.com/${batch * 18 + i}`, title: `one two three Title ${i}`, content: `Snippet ${i}` })) })));
    const result = await pending;
    expect(result.ok).toBe(true);
    expect(result.sources).toHaveLength(2);
    expect(result.text).toContain('[2]');expect(result.text).not.toContain('[3]');
    expect(result.text).not.toContain('[object Object]');
    expect(nativeFetch).toHaveBeenCalledTimes(3);
  });
  it('falls back through Purili to configured Tavily for failed queries', async () => {
    vi.mocked(nativeFetch).mockImplementation(async input => !String(input).includes('api.tavily.com') ? new Response('', { status: 503 })
      : Response.json({ results: [{ title: 'Found query', url: 'https://example.com', content: 'evidence' }] }));
    const result = await webSearch(['query'], { ...DEFAULT_SETTINGS, apiKeys: { ...DEFAULT_SETTINGS.apiKeys, tavily: 'test-key' } });
    expect(result.ok).toBe(true);
    expect(result.text).toContain('tavily');
    expect(result.text).toContain('HTTP 503');
    expect(nativeFetch).toHaveBeenCalledTimes(3);
  });
  it('keeps useful results when another query fails', async () => {
    vi.mocked(nativeFetch).mockImplementation(async input => String(input).includes('q=bad') ? new Response('', { status: 500 })
      : Response.json({ results: [{ title: 'Found good', url: 'https://example.com', content: 'evidence' }] }));
    const result = await webSearch(['good', 'bad'], searxng);
    expect(result.ok).toBe(true); expect(result.sources).toHaveLength(1);
  });
  it('reports failures without inventing a fallback source', async () => {
    vi.mocked(nativeFetch).mockRejectedValue(new Error('offline'));
    const result = await webSearch(['query'], searxng);
    expect(result.ok).toBe(false); expect(result.sources).toEqual([]); expect(result.text).toContain('Поиск не удался'); expect(result.diagnostics?.join()).toContain('offline');
    expect(result.text).toContain('Запустите Docker Desktop');
  });
  it('does not run further providers after user cancellation', async () => {
    const controller = new AbortController();
    vi.mocked(nativeFetch).mockImplementation(async () => { controller.abort(); throw new Error('cancel'); });
    await expect(webSearch(['query'], DEFAULT_SETTINGS, controller.signal)).rejects.toThrow();
    expect(nativeFetch).toHaveBeenCalledTimes(1);
  });
  it('does not search greetings even if called directly', async () => {
    expect((await webSearch(['Привет!'], DEFAULT_SETTINGS)).sources).toEqual([]);
    expect(nativeFetch).not.toHaveBeenCalled();
  });
  it('sets strict Safe Search, language and engine parameters and uses IPv4 loopback', async () => {
    vi.mocked(nativeFetch).mockResolvedValue(Response.json({ results: [] }));
    await webSearch(['Genshin Impact 7.2 banners'], { ...searxng, apiKeys: { searxng: 'http://localhost:8080/prefix/search/' } });
    const url = new URL(String(vi.mocked(nativeFetch).mock.calls[0][0]));
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.pathname).toBe('/prefix/search');
    expect(url.searchParams.get('safesearch')).toBe('2');
    expect(url.searchParams.get('language')).toBe('en');
    expect(url.searchParams.get('engines')).toBe('google,bing,duckduckgo,wikipedia');
    expect(vi.mocked(nativeFetch).mock.calls[0][1]?.maxRedirections).toBe(0);
  });
  it('rejects a SearXNG body above the byte limit before parsing JSON', async () => {
    vi.mocked(nativeFetch).mockResolvedValue(new Response(' '.repeat(2_000_001)));
    const result = await webSearch(['query'], searxng);
    expect(result.ok).toBe(false);
    expect(result.diagnostics?.join()).toContain('превышает 2 МБ');
  });
  it('rejects unrelated and old-version sources and tries Purili instead', async () => {
    vi.mocked(nativeFetch).mockImplementation(async input => String(input).includes('puri.li')
      ? Response.json({ results: [{ url: 'https://example.com/genshin/7.2', title: 'Genshin Impact 7.2 banners' }] })
      : Response.json({ results: [
        { url: 'https://example.com/genshin/6.5', title: 'Genshin Impact 6.5 banners' },
        { url: 'https://example.com/other/7.2', title: 'Unrelated software 7.2' },
        { url: 'https://porn.example.com/genshin/7.2', title: 'Genshin Impact 7.2 banners' },
      ] }));
    const result = await webSearch(['Genshin Impact 7.2 banners'], DEFAULT_SETTINGS);
    expect(result.ok).toBe(true); expect(result.sources).toHaveLength(1);
    expect(result.sources[0].url).toBe('https://example.com/genshin/7.2');
    expect(result.text).toContain('purili'); expect(nativeFetch).toHaveBeenCalledTimes(2);
  });
  it('switches to Purili after five seconds even if the transport ignores abort', async () => {
    vi.useFakeTimers();
    let primarySignal: AbortSignal | undefined;
    vi.mocked(nativeFetch).mockImplementation((input, options) => {
      if (!String(input).includes('puri.li')) { primarySignal = options?.signal as AbortSignal; return new Promise(() => {}); }
      return Promise.resolve(Response.json({ results: [{ url: 'https://example.com/query', title: 'query evidence' }] }));
    });
    const pending = webSearch(['query'], DEFAULT_SETTINGS);
    await vi.advanceTimersByTimeAsync(4999);
    expect(nativeFetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).ok).toBe(true);
    expect(primarySignal?.aborted).toBe(true); expect(nativeFetch).toHaveBeenCalledTimes(2);
  });
  it('applies the same deadline while waiting for the response body', async () => {
    vi.useFakeTimers();
    vi.mocked(nativeFetch).mockResolvedValue(new Response(new ReadableStream({ start() {} })));
    const pending = webSearch(['query'], searxng);
    await vi.advanceTimersByTimeAsync(5000);
    expect((await pending).sources).toEqual([]);
  });
});

describe('native filesystem tools', () => {
  it('reads an absolute path without a workspace directory', async () => {
    vi.mocked(stat).mockResolvedValue({ size: 20 } as Awaited<ReturnType<typeof stat>>);
    vi.mocked(readTextFile).mockResolvedValue('file evidence');
    const result = await executeTool('read_file', { path: 'C:\\Users\\Name\\Downloads\\test.txt' }, null, DEFAULT_SETTINGS);
    expect(result.ok).toBe(true); expect(result.text).toContain('file evidence');
    expect(readTextFile).toHaveBeenCalledWith('C:\\Users\\Name\\Downloads\\test.txt');
  });
  it('requires a directory for relative paths and reports browser limitations explicitly', async () => {
    expect((await executeTool('read_file', { path: 'test.txt' }, null, DEFAULT_SETTINGS)).ok).toBe(false);
    vi.mocked(isTauri).mockReturnValue(false);
    expect((await executeTool('list_files', { path: 'C:\\' }, null, DEFAULT_SETTINGS)).text).toContain('npm run tauri:dev');
    expect(readDir).not.toHaveBeenCalled();
  });
  it('prevents the generic dispatcher from bypassing the native create-file grant', async () => {
    const result = await executeTool('create_file', { path: '/notes.txt', content: 'Привет' }, null, DEFAULT_SETTINGS);
    expect(result.ok).toBe(false);
    expect(result.text).toContain('нативного разрешения');
    expect(open).not.toHaveBeenCalled();
  });
  it('never accesses an existing file on the rejected direct-write path', async () => {
    const result = await executeTool('create_file', { path: '/notes.txt', content: 'new' }, null, DEFAULT_SETTINGS);
    expect(result.ok).toBe(false);
    expect(open).not.toHaveBeenCalled();
    expect(stat).not.toHaveBeenCalled();
  });
  it('propagates cancellation before the rejected direct-write path can do I/O', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(executeTool('create_file', { path: '/notes.txt', content: 'done' }, null, DEFAULT_SETTINGS, controller.signal)).rejects.toHaveProperty('name','AbortError');
    expect(open).not.toHaveBeenCalled();
  });
  it('searches text contents and reports line numbers, skipping symlinks and binaries', async () => {
    vi.mocked(readDir).mockResolvedValue([
      { name: 'notes.txt', isFile: true, isDirectory: false, isSymlink: false },
      { name: 'secret.txt', isFile: true, isDirectory: false, isSymlink: true },
      { name: 'image.png', isFile: true, isDirectory: false, isSymlink: false },
    ]);
    vi.mocked(stat).mockResolvedValue({ size: 20 } as Awaited<ReturnType<typeof stat>>);
    vi.mocked(readTextFile).mockResolvedValue('first\nSearch TARGET\nlast');
    const result = await executeTool('local_search', { query: 'target', path: '/notes' }, null, DEFAULT_SETTINGS);
    expect(result.ok).toBe(true); expect(result.text).toContain('/notes/notes.txt:2'); expect(readTextFile).toHaveBeenCalledTimes(1);
  });
});

it('resolves Downloads through the OS instead of the project folder',async()=>{vi.mocked(readDir).mockResolvedValue([{name:'example.txt',isFile:true,isDirectory:false,isSymlink:false}]);const result=await executeTool('list_files',{path:'@downloads'},'Z:/project',DEFAULT_SETTINGS);expect(result.ok).toBe(true);expect(readDir).toHaveBeenCalledWith('C:/Users/Fixture/Downloads');expect(result.text).toContain('example.txt');});

it('never passes an HTTP URL to native file metadata',async()=>{
 const result=await executeTool('read_file',{path:'эту страницу: https://ria.ru/'},'Z:/test',DEFAULT_SETTINGS);
 expect(result.ok).toBe(false);expect(result.text).toContain('read_webpage');expect(stat).not.toHaveBeenCalled();expect(readTextFile).not.toHaveBeenCalled();
});
