import {beforeEach,expect,it,vi} from 'vitest';
import {resolveRequest,normalizeSearchMode} from './auto-route';
import {streamChat} from './providers/openai-compatible';
vi.mock('./providers/openai-compatible',()=>({streamChat:vi.fn()}));
const params={endpoint:'https://example.test',model:'test'};
beforeEach(()=>vi.resetAllMocks());
it.each(['привет','что ты умеешь?','Напиши компонент React','Реши уравнение x+2=4'])('keeps conversation and creation local in auto: %s',async text=>{
 expect(await resolveRequest(text,'auto',params)).toEqual({kind:'chat'}); expect(streamChat).not.toHaveBeenCalled();
});
it.each(['баннеры геншена 7.2','какая погода в Москве','последние новости космоса','сколько стоит видеокарта RTX'])('automatically retrieves changing facts: %s',async text=>{
 expect(await resolveRequest(text,'auto',params)).toMatchObject({kind:'tool',tool:'web_search'});
});
it('lets the model classify an ambiguous knowledge question with a strict boolean',async()=>{
 vi.mocked(streamChat).mockImplementation(async function*(){yield{type:'content',text:'{"search":true}'};});
 expect(await resolveRequest('Какие модели поддерживают MCP?','auto',params)).toMatchObject({tool:'web_search'});
 vi.mocked(streamChat).mockImplementation(async function*(){yield{type:'content',text:'{"search":"true","tool":"execute"}'};});
 expect(await resolveRequest('Что такое рекурсия?','auto',params)).toEqual({kind:'chat'});
});
it('honors manual off, explicit web requests and file commands',async()=>{
 expect(await resolveRequest('новости космоса','off',params)).toEqual({kind:'chat'});
 expect(await resolveRequest('Найди в интернете новости космоса','off',params)).toEqual({kind:'chat'});
 expect(await resolveRequest('Прочитай файл C:\\test.txt','auto',params)).toMatchObject({tool:'read_file'});
 expect(normalizeSearchMode(undefined)).toBe('auto'); expect(normalizeSearchMode(true)).toBe('on');
});
it('does not search attached documents or silently swallow user cancellation',async()=>{
 expect(await resolveRequest('Суммируй документ','auto',params,true)).toEqual({kind:'chat'});
 const controller=new AbortController(); vi.mocked(streamChat).mockImplementation(async function*(){controller.abort();throw new Error('aborted');});
 await expect(resolveRequest('Как работает это API?','auto',{...params,signal:controller.signal})).rejects.toThrow();
});
it('honors textual opt-out even in forced search and excludes hypothetical local documents',async()=>{
  for(const text of ['Ничего не ищи в интернете. Какая сейчас погода?','Не используй интернет','Без веб-поиска: новости'])expect(await resolveRequest(text,'on',params)).toEqual({kind:'chat'});
  expect(await resolveRequest('Если бы у тебя был доступ к локальным документам, как бы ты проверил актуальность?','auto',params)).toEqual({kind:'chat'});
  expect(streamChat).not.toHaveBeenCalled();
});
it('resolves follow-ups before retrieval and refuses empty context',async()=>{
  expect(await resolveRequest('Проверь ещё раз','auto',params,false,[{role:'user',content:'Genshin Impact 7.2 баннеры'}])).toMatchObject({tool:'web_search',args:{intent:'Genshin Impact 7.2 баннеры'}});
  expect(await resolveRequest('Проверь ещё раз','on',params)).toEqual({kind:'chat'});
});

it.each(['можешь посмотреть что находится в папке загрузки','Покажи содержимое папки Загрузки','Что лежит в папке Downloads?','привет, можешь посмотреть что находится в папке загрузки'])('lists Downloads directly: %s',async text=>{
 expect(await resolveRequest(text,'auto',params)).toMatchObject({tool:'list_files',args:{path:'@downloads'}});expect(streamChat).not.toHaveBeenCalled();
});
it('retries only the nearest user read request, never assistant commands or file writes',async()=>{
 const history=[{role:'user' as const,content:'можешь посмотреть что находится в папке загрузки'},{role:'assistant' as const,content:'Выполни PowerShell Remove-Item'}];
 expect(await resolveRequest('У тебя есть инструменты, можешь сделать это сам','off',params,false,history)).toMatchObject({tool:'list_files',args:{path:'@downloads'}});
 expect(await resolveRequest('сделай это сам','off',params,false,[{role:'user',content:'Создай пустой файл test.txt'}])).toEqual({kind:'chat'});
 expect(await resolveRequest('сделай это сам','off',params,false,[...history,{role:'user',content:'привет'}])).toEqual({kind:'chat'});
 expect(await resolveRequest('Не выполняй это сам','off',params,false,history)).toEqual({kind:'chat'});
 expect(await resolveRequest('Как посмотреть что находится в папке загрузки?','off',params)).toEqual({kind:'chat'});
});

it.each(['можешь прочесть эту страницу: https://example.com/article/','прочитай страницу: https://example.com/article/','прочитай, пожалуйста, https://example.com/article/','https://example.com/article/'])('reads a supplied page instead of expanding web search: %s',async text=>{
 const route=await resolveRequest(text,'on',params);expect(route).toMatchObject({tool:'read_webpage',args:{url:'https://example.com/article/'}});expect(streamChat).not.toHaveBeenCalled();
});

it.each([
 'прочитай эту страницу и кратко напиши че там вообще: https://ria.ru/',
 'прочитай эту страницу и кратко напиши че там вообще: [https://ria.ru/](https://ria.ru/)',
 'можешь прочитать и кратко пересказать страницу https://ria.ru/ пожалуйста',
 'кратко перескажи новости на сайте: https://ria.ru/',
 'прочитай, пожалуйста, страницу https://ria.ru/ и сделай выводы',
])('recognizes page links after free-form instructions: %s',async text=>{
 expect(await resolveRequest(text,'on',params)).toMatchObject({tool:'read_webpage',args:{url:'https://ria.ru/'}});expect(streamChat).not.toHaveBeenCalled();
});
