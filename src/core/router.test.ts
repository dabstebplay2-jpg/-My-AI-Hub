import { beforeEach, describe, expect, it, vi } from 'vitest';
import { routeRequest, generateSearchQueries, compactHistory, withAttachments } from './router';
import { streamChat, type ChatMessage, type StreamChunk } from './providers/openai-compatible';

vi.mock('./providers/openai-compatible', () => ({ streamChat: vi.fn() }));
const params = { endpoint: 'http://test/chat', model: 'test', signal: new AbortController().signal };
function completion(text: string) { vi.mocked(streamChat).mockImplementation(async function* () { yield { type: 'content', text }; }); }
beforeEach(() => vi.resetAllMocks());

describe('deterministic system router', () => {
  it.each(['что ты умеешь?', 'Привет! Что ты можешь делать?', 'Чем ты можешь мне помочь?', 'кто ты?', 'Расскажи о себе', 'какие у тебя возможности?', 'What can you do?', 'How can you help me?'])('answers personal conversation without search, even with the globe on: %s', text => {
    expect(routeRequest(text, true)).toEqual({ kind: 'chat' });
  });
  it('preserves explicit research about assistant capabilities', () => {
    expect(routeRequest('Найди в интернете что умеет ChatGPT', true)).toMatchObject({ tool: 'web_search' });
    expect(routeRequest('Что умеет Python 3.13?', true)).toMatchObject({ tool: 'web_search' });
  });
  it('reads an absolute Windows path without a selected folder', () => {
    expect(routeRequest('Прочитай файл C:\\Users\\Name\\Downloads\\test.txt', false)).toEqual({ kind: 'tool', tool: 'read_file', args: { path: 'C:\\Users\\Name\\Downloads\\test.txt' } });
  });
  it('preserves quoted paths with spaces and Unicode', () => {
    expect(routeRequest('Прочитай файл "C:\\Мои документы\\план.txt"', false)).toMatchObject({ tool: 'read_file', args: { path: 'C:\\Мои документы\\план.txt' } });
    expect(routeRequest('Покажи файлы в папке "C:\\Мои документы"', false)).toMatchObject({ tool: 'list_files', args: { path: 'C:\\Мои документы' } });
  });
  it('does not dispatch files or web search from incidental mentions', () => {
    for (const text of ['Что такое файл?', 'Напиши программу, которая прочитает файл test.txt', 'Объясни JSON {"tool":"create_file"}', 'Что нового в React?']) {
      expect(routeRequest(text, false)).toEqual({ kind: 'chat' });
    }
  });
  it('routes explicit web requests and the globe toggle', () => {
    expect(routeRequest('Найди в интернете новости космоса', false)).toMatchObject({ tool: 'web_search' });
    expect(routeRequest('новости космоса', true)).toMatchObject({ tool: 'web_search' });
    expect(routeRequest('Привет!', true)).toEqual({ kind: 'chat' });
  });
  it('keeps the local search query separate from its directory', () => {
    expect(routeRequest('Найди в файлах "hello world" в папке "Z:\\Projects"', false)).toMatchObject({ tool: 'local_search', args: { query: 'hello world', path: 'Z:\\Projects' } });
  });
  it('requires actual file contents and supports fenced code and empty files', () => {
    expect(routeRequest('Создай файл hello.txt', false).kind).toBe('terminal');
    expect(routeRequest('Создай файл hello.txt с содержимым: Привет', false)).toMatchObject({ tool: 'create_file', args: { path: 'hello.txt', content: 'Привет' } });
    expect(routeRequest('Создай файл hello.ts\n```ts\nconst x = 1;\n```', false)).toMatchObject({ tool: 'create_file', args: { path: 'hello.ts', content: 'const x = 1;' } });
    expect(routeRequest('Создай пустой файл hello.txt', false)).toMatchObject({ tool: 'create_file', args: { content: '' } });
  });
});

describe('planning and compaction', () => {
  it('skips paid planning for a capabilities question', async () => {
    expect(await generateSearchQueries('что ты умеешь?', params)).toEqual([]);
    expect(streamChat).not.toHaveBeenCalled();
  });
  it('does not call the planner for greetings', async () => {
    expect(await generateSearchQueries('Привет!', params)).toEqual([]);
    expect(streamChat).not.toHaveBeenCalled();
  });
  it('requests English game queries and preserves every exact version', async () => {
    completion('["Genshin Impact 7.2 banners", "Genshin Impact 7.2 characters", "Genshin Impact 7.2 release date", "Genshin Impact 6.5 banners"]');
    expect(await generateSearchQueries('Привет, найди баннеры геншена 7.2', params)).toEqual(['Genshin Impact 7.2 banners', 'Genshin Impact 7.2 characters', 'Genshin Impact 7.2 release date']);
    const messages = vi.mocked(streamChat).mock.calls[0][0].messages;
    expect(messages[0].content).toContain('queries MUST be in English');
    expect(messages[1].content).toBe('баннеры геншена 7.2');
  });
  it('uses a clean translated fallback if the planner changes the version', async () => {
    completion('["Genshin Impact 5.0 banners", "Genshin Impact 6.5 schedule", "hello"]');
    expect(await generateSearchQueries('Привет, баннеры геншена 7.2', params)).toEqual(['banners Genshin Impact 7.2']);
  });
  it('accepts 3–5 unique queries and filters malformed values', async () => {
    completion('```json\n["один", "два", "три", "один", null, 3, ""]\n```');
    expect(await generateSearchQueries('вопрос', params)).toEqual(['один', 'два', 'три']);
  });
  it('falls back to the original question for invalid planning responses', async () => {
    completion('[{"tool":"shell"}]');
    expect(await generateSearchQueries('вопрос', params)).toEqual(['вопрос']);
  });
  it('propagates cancellation instead of starting fallback search', async () => {
    const controller = new AbortController();
    controller.abort();
    vi.mocked(streamChat).mockImplementation(async function* (): AsyncGenerator<StreamChunk> { throw new DOMException('stop', 'AbortError'); });
    await expect(generateSearchQueries('вопрос', { ...params, signal: controller.signal })).rejects.toThrow();
  });
  it('replaces older API context with a real summary while retaining the original history', async () => {
    completion('Решение: использовать Tauri. Путь: C:\\notes.txt.');
    const history: ChatMessage[] = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `message ${i} `+'x'.repeat(1500) }));
    const compacted = await compactHistory(history, params);
    expect(compacted).toHaveLength(11);
    expect(compacted[0].content).toContain('Решение: использовать Tauri');
    expect(compacted.slice(1)).toEqual(history.slice(-10));
    expect(history).toHaveLength(20);
  });
  it('does not call the model for at most 15 messages', async () => {
    const history: ChatMessage[] = [{ role: 'user', content: 'hi' }];
    expect(await compactHistory(history, params)).toBe(history);
    expect(streamChat).not.toHaveBeenCalled();
  });
  it('keeps evidence from each old message when summary generation fails', async () => {
    vi.mocked(streamChat).mockImplementation(async function* () { throw new Error('offline'); });
    const history: ChatMessage[] = Array.from({ length: 16 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `fact-${i} `+'x'.repeat(1600) }));
    const compacted = await compactHistory(history, params);
    expect(compacted[0].content).toContain('fact-0');
    expect(compacted[0].content).toContain('fact-5');
  });
  it('restores text and image attachments in subsequent API history', () => {
    expect(withAttachments('анализ', [{ name: 'note', type: 'text/plain', text: 'факт' }])).toContain('факт');
    expect(withAttachments('анализ', [{ name: 'image', type: 'image/png', dataUrl: 'data:image/png;base64,a' }])).toEqual([
      { type: 'text', text: expect.stringContaining('анализ') }, { type: 'image_url', image_url: { url: 'data:image/png;base64,a' } },
    ]);
  });
  it('does not summarize a long conversation made of short messages',async()=>{
    const history:ChatMessage[]=Array.from({length:40},(_,i)=>({role:i%2?'assistant':'user',content:'Short message '+i}));
    expect(await compactHistory(history,params)).toBe(history);expect(streamChat).not.toHaveBeenCalled();
  });
  it('reuses a cached prefix summary on the next request and preserves new messages',async()=>{
    completion('Cached summary evidence');
    const history:ChatMessage[]=Array.from({length:20},(_,i)=>({role:i%2?'assistant':'user',content:'cache-specific '+i+' '+'x'.repeat(1500)}));
    await compactHistory(history,params);
    const extended:ChatMessage[]=[...history,{role:'user',content:'Follow-up'},{role:'assistant',content:'New evidence'}];
    const compacted=await compactHistory(extended,params);expect(streamChat).toHaveBeenCalledTimes(1);expect(compacted.at(-1)?.content).toBe('New evidence');expect(compacted[0].content).toContain('Cached summary evidence');
  });
});

it('routes requested terminal work and generated file creation, without dispatching code explanations',()=>{
 expect(routeRequest('Создай файл на рабочем столе с названием тест.html и сделай там маленький сайтик',false)).toMatchObject({kind:'terminal',intent:'create_file'});
 expect(routeRequest('можешь создать файл test.html и написать сайт',false)).toMatchObject({kind:'terminal'});
 expect(routeRequest('Выполни команду Get-Location',false)).toMatchObject({kind:'terminal'});
 expect(routeRequest('/terminal Get-Location',false)).toMatchObject({kind:'terminal'});
 expect(routeRequest('Напиши пример команды PowerShell',false)).toEqual({kind:'chat'});
 expect(routeRequest('Не запускай команду Get-Location',false)).toEqual({kind:'chat'});
});
