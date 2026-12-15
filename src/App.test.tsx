// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { exportChat, EMPTY_STATE, newChat, newProject,parseWorkspace } from './core/workspace';
import {newExecution} from './core/execution';
import { legacyWorkspace, readWorkspace, writeWorkspace } from './core/storage';
import { fetchModels, streamChat } from './core/providers/openai-compatible';
import { executeTool } from './core/tools';
import { chooseDirectory, saveTextFile,resolveFilePath,request } from './core/native';
import * as codingNative from './core/coding-native';
import { discoverReasoning, polzaCapability } from './core/reasoning';
import { getProvider,PROVIDERS } from './config/providers';
import { resolveRequest } from './core/auto-route';
import {prepareChatEnvironment} from './core/chat-terminal';
import { routeRequest } from './core/router';
import {fallbackPlan} from './core/research/planner';
import type {ResearchReport} from './core/research/types';

vi.mock('./core/model-capabilities',async original=>{const mod=await original<typeof import('./core/model-capabilities')>();return {...mod,resolveModelCapabilities:vi.fn(async params=>mod.capabilitiesFromMetadata(params,params.providerId==='anthropic'?'anthropic':params.protocol==='ollama'||params.providerId==='ollama'?'ollama':'compatible',{context_length:16384,supports_tools:true}))};});
vi.mock('./core/chat-terminal',async original=>({...await original<object>(),prepareChatEnvironment:vi.fn()}));
vi.mock('./core/storage', () => ({ legacyWorkspace: vi.fn(), readWorkspace: vi.fn(), writeWorkspace: vi.fn() }));
vi.mock('./core/providers/openai-compatible', async importOriginal => ({ ...await importOriginal<object>(), streamChat: vi.fn(), fetchModels: vi.fn() }));
vi.mock('./core/tools', async importOriginal => ({ ...await importOriginal<object>(), executeTool: vi.fn() }));
vi.mock('./core/native', async importOriginal => ({ ...await importOriginal<object>(),request:vi.fn(), saveTextFile: vi.fn(), chooseDirectory: vi.fn(),resolveFilePath:vi.fn() }));
vi.mock('./core/coding-native', () => ({ codeList: vi.fn(), codeRead: vi.fn(), codeRules: vi.fn(), codeCancel: vi.fn(), codeAccessStatus: vi.fn(), codeRun:vi.fn(), codePrepareCommand:vi.fn(),codeApproveCommand:vi.fn(),codeCheckpoints:vi.fn(),prepareNativeFile:vi.fn(),writeNativeFile:vi.fn() }));
vi.mock('./core/reasoning', async original => ({ ...await original<object>(), discoverReasoning: vi.fn() }));
vi.mock('./core/auto-route', async original => ({ ...await original<object>(), resolveRequest: vi.fn() }));

it('answers literal arithmetic locally without a configured cloud key or model generation',async()=>{
  localStorage.setItem('ai-hub-settings-v20',JSON.stringify({apiKeys:{}}));vi.mocked(executeTool).mockResolvedValue({ok:true,text:'15 × 20 = 300',sources:[]});
  const user=await start();await send(user,'Сколько будет 15 × 20?');await screen.findByText('300',{selector:'.message-text p'});expect(executeTool).toHaveBeenCalledWith('calculate',{expression:'15 × 20'},null,expect.anything(),expect.anything());expect(streamChat).not.toHaveBeenCalled();expect(screen.queryByRole('dialog',{name:'Настройки'})).toBeNull();
});
it('answers the operating-system date without a configured cloud key or any external tool',async()=>{
  localStorage.setItem('ai-hub-settings-v20',JSON.stringify({apiKeys:{}}));const user=await start();await send(user,'Какое сегодня число?');await screen.findByText(new RegExp(String(new Date().getFullYear())),{selector:'.message-text p'});expect(streamChat).not.toHaveBeenCalled();expect(executeTool).not.toHaveBeenCalled();expect(screen.queryByRole('dialog',{name:'Настройки'})).toBeNull();
});
it('runs explicit web search through the standalone tool without requiring a model key',async()=>{
  localStorage.setItem('ai-hub-settings-v20',JSON.stringify({apiKeys:{}}));
  vi.mocked(executeTool).mockResolvedValue({ok:true,text:'Получен источник',sources:[{url:'https://example.org/python',title:'Документация Python',snippet:'Источник'}]});
  const user=await start();
  await send(user,'/search Документация Python');
  await screen.findByText('Найдено источников: 1.');
  expect(executeTool).toHaveBeenCalledWith('web_search',{queries:['Документация Python'],intent:'Документация Python'},null,expect.anything(),expect.anything());
  expect(streamChat).not.toHaveBeenCalled();
  expect(resolveRequest).not.toHaveBeenCalled();
});

function requestText(params:Parameters<typeof streamChat>[0]){return [...params.messages.map(m=>typeof m.content==='string'?m.content:JSON.stringify(m.content)),...(params.contextSections||[]).map(s=>s.text)].join('\n');}
function fixture() {
  const first = { ...newProject(), id: 'p1', name: 'Луна', instructions: 'Отвечай для астрономов', documents: [{ id: 'd1', name: 'moon.txt', text: 'Лунный факт: 384400 км' }] };
  const second = { ...newProject(), id: 'p2', name: 'Приватный', instructions: 'Инструкция другого проекта', documents: [{ id: 'd2', name: 'secret.txt', text: 'Секрет другого проекта' }] };
  const chat = { ...newChat('p1'), id: 'c1', title: 'Первый диалог', messages: [{ role: 'user' as const, content: 'Расскажи о Луне' }, { role: 'assistant' as const, content: '```html index.html\n<h1>Original</h1>\n```' }] };
  const old = { ...newChat(), id: 'c2', title: 'Старый диалог', messages: [{ role: 'user' as const, content: 'Спрятанный единорог' }] };
  return { ...EMPTY_STATE, projects: { p1: first, p2: second }, chats: { c1: chat, c2: old }, activeProjectId: 'p1', activeChatId: 'c1' };
}
beforeEach(() => {
  vi.resetAllMocks(); localStorage.clear();vi.mocked(prepareChatEnvironment).mockResolvedValue({root:'C:/fixture',desktop:'C:/Users/Fixture/Desktop',downloads:'C:/Users/Fixture/Downloads'});
  Object.defineProperty(window, 'matchMedia', { writable: true, value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })) });
  localStorage.setItem('ai-hub-settings-v20', JSON.stringify({ apiKeys: { polza: 'test-key' } }));
  vi.mocked(legacyWorkspace).mockImplementation(fixture);
  vi.mocked(readWorkspace).mockResolvedValue(null);
  vi.mocked(writeWorkspace).mockResolvedValue(); vi.mocked(fetchModels).mockResolvedValue([]);
  vi.mocked(request).mockImplementation(async url=>Response.json({data:(PROVIDERS.find(p=>p.modelsEndpoint===String(url))?.models||[]).map(id=>({id,type:'chat'}))}));
  vi.mocked(saveTextFile).mockResolvedValue();
  vi.mocked(resolveFilePath).mockImplementation(async path=>path);
  vi.mocked(discoverReasoning).mockResolvedValue(null);
  vi.mocked(resolveRequest).mockImplementation(async (text,mode)=>routeRequest(text,mode==='on'));
  vi.mocked(codingNative.codeAccessStatus).mockResolvedValue('always_ask');
  vi.mocked(codingNative.prepareNativeFile).mockImplementation(async(root,path,content)=>({id:'native-file-grant',root,command:`Новый файл ${path}: ${content.length} символов`,shell:'powershell',scope:'host',operation:'create_file',timeout:60,needsApproval:true,approved:false}));
  vi.mocked(codingNative.writeNativeFile).mockResolvedValue({FullName:'story.txt',Length:3000,Words:240,Verified:true});
  vi.mocked(streamChat).mockImplementation(async function* () { yield { type: 'content', text: 'Проверенный ответ' }; });
});
afterEach(() => cleanup());

async function start() { const user = userEvent.setup(); render(<App/>); await screen.findByRole('button', { name: 'Новый чат' }); return user; }
async function send(user: ReturnType<typeof userEvent.setup>, text: string) { await user.type(screen.getByRole('textbox', { name: 'Сообщение' }), text); const consent=screen.queryByRole('checkbox',{name:/Разрешаю передать материалы/});if(consent)await user.click(consent);await user.click(screen.getByRole('button', { name: 'Отправить сообщение' })); }

it('reviews external local-file transmission before any request and restores the draft on cancellation',async()=>{
  const chat=newChat();chat.title='Local files fixture';const state={...fixture(),chats:{[chat.id]:chat},activeChatId:chat.id,activeProjectId:null,projects:{}};
  vi.mocked(legacyWorkspace).mockReturnValue(state);vi.mocked(readWorkspace).mockResolvedValue(state);
  const user=await start();const query='Прочитай локальный файл C:/fixture/safe.txt';await send(user,query);
  expect(await screen.findByRole('dialog',{name:'Передача материалов провайдеру'})).toBeTruthy();expect(streamChat).not.toHaveBeenCalled();expect(executeTool).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button',{name:'Отмена'}));await waitFor(()=>expect((screen.getByRole('textbox',{name:'Сообщение'}) as HTMLTextAreaElement).value).toBe(query));
  await user.click(screen.getByRole('button',{name:'Отправить сообщение'}));await user.click(await screen.findByRole('button',{name:'Передать и продолжить'}));await screen.findByText('Проверенный ответ');
});
it('also reviews historical local tool results when switching to an external conversation',async()=>{
  const chat=newChat();chat.title='Local history fixture';chat.messages=[{role:'user',content:'Прочитай локальный файл'},{role:'assistant',content:'Прочитано.'}];chat.toolContexts[1]='LOCAL_DATA_FIXTURE';
  const run=newExecution();run.status='completed';run.events=[{id:'local-read',runId:run.id,type:'tool',status:'completed',timestamp:1,payload:{summary:'Чтение файла',tool:'read_file',result:'LOCAL_DATA_FIXTURE'}}];chat.executions={[1]:run};
  const state={...fixture(),chats:{[chat.id]:chat},activeChatId:chat.id,activeProjectId:null,projects:{}};vi.mocked(legacyWorkspace).mockReturnValue(state);vi.mocked(readWorkspace).mockResolvedValue(state);
  const user=await start();await send(user,'Привет');expect(await screen.findByRole('dialog',{name:'Передача материалов провайдеру'})).toBeTruthy();expect(streamChat).not.toHaveBeenCalled();
});

describe('restored conversation renderer regressions',()=>{
 function oldWorkspace(){
  const chat=newChat();chat.id='restored-web';chat.title='Сохранённый диалог';
  chat.messages=[...Array.from({length:12},(_,i)=>[{role:'user' as const,content:`Старое сообщение ${i+1}: объясни пример.`},{role:'assistant' as const,content:`### Ответ ${i+1}\n\nТекст с **выделением** и [источником](https://www.python.org/).\n\n> Цитата\n\n| Поле | Значение |\n| --- | --- |\n| Контекст | 8192 |\n\n\`\`\`python\nprint('Пример')\n\`\`\``}]).flat(),{role:'user',content:'Измени интерфейс проекта на Vue 3. Ничего не ищи в интернете.'},{role:'assistant',content:'Параметры проекта сохранены.'},{role:'user',content:'Найди официальный сайт Python с помощью веб-поиска.'},{role:'assistant',content:'Историческое ошибочное сообщение: нет веб-инструментов.'}];
  const run=newExecution();run.status='completed';run.task={id:'old-task',request:'Найди официальный сайт Python с помощью веб-поиска.',provider:'ollama',model:'local',capabilities:['discover_tools']};run.events=[{id:run.id+':discovery',runId:run.id,type:'tool',status:'completed',timestamp:Date.now(),payload:{summary:'Выбор возможностей',tool:'discover_tools',arguments:{group:'web'},result:'[]'}}];chat.executions={[27]:run};
  return parseWorkspace(JSON.parse(JSON.stringify({...EMPTY_STATE,chats:{[chat.id]:chat},activeChatId:chat.id,projects:{}})));
 }
 it('opens a persisted long conversation with Markdown and action history without replaying tools',async()=>{
  vi.mocked(readWorkspace).mockResolvedValue(oldWorkspace());await start();
  await screen.findByText('Историческое ошибочное сообщение: нет веб-инструментов.');
  expect(screen.getAllByText('Контекст')).toHaveLength(12);expect(screen.getAllByRole('table')).toHaveLength(12);
  expect(screen.getByText('Выбор возможностей')).toBeTruthy();expect(executeTool).not.toHaveBeenCalled();expect(streamChat).not.toHaveBeenCalled();
 });
 it('discovers/searches/reads in the old chat and restores the new result without executing it again',async()=>{
  vi.mocked(readWorkspace).mockResolvedValue(oldWorkspace());
  vi.mocked(resolveRequest).mockResolvedValue({kind:'chat'});
  const url='https://www.python.org/';let turn=0;
  vi.mocked(streamChat).mockImplementation(async function*(){
   const actions=[['discover_tools',{group:'web'}],['web_search',{queries:['Python official website']}],['read_webpage',{url}]] as const;
   if(turn<actions.length){const [name,args]=actions[turn++];yield {type:'tool_calls',text:'',toolCalls:[{id:'restore-'+turn,type:'function',function:{name,arguments:JSON.stringify(args)}}]};}
   else yield {type:'content',text:'Официальный сайт языка Python — [Welcome to Python.org](https://www.python.org/). На нём размещены сведения о языке программирования Python.'};
  });
  vi.mocked(executeTool).mockImplementation(async name=>({ok:true,text:'Welcome to Python.org. The official home of the Python Programming Language.',sources:[{url,title:'Welcome to Python.org',snippet:'The official home of the Python Programming Language.'}],...(name==='read_webpage'?{document:{url,title:'Welcome to Python.org',text:'The official home of the Python Programming Language. Python is a programming language.',headings:['Welcome to Python.org'],tables:[],pages:1,status:'read' as const,retrievedAt:new Date().toISOString()}}:{})}));
  const user=await start();await screen.findByText('Историческое ошибочное сообщение: нет веб-инструментов.');await send(user,'Найди официальный сайт Python с помощью веб-поиска. Открой страницу.');
  await waitFor(()=>expect(vi.mocked(executeTool).mock.calls.some(([name])=>name==='read_webpage')).toBe(true));
  await waitFor(()=>expect(screen.queryByRole('button',{name:'Остановить генерацию'})).toBeNull(),{timeout:5000});
  await waitFor(()=>expect(vi.mocked(writeWorkspace).mock.calls.at(-1)?.[0].chats['restored-web'].research?.[29]?.documents.some(d=>d.url===url&&d.status==='read')).toBe(true));
  const saved=vi.mocked(writeWorkspace).mock.calls.at(-1)![0];
  expect(saved.chats['restored-web'].messages).toHaveLength(30);expect(saved.chats['restored-web'].research?.[29]?.documents.some(d=>d.url===url&&d.status==='read')).toBe(true);
  expect(saved.chats['restored-web'].executions?.[29]?.events.find(e=>e.payload.tool==='discover_tools')?.payload.result).toContain('web_search');
  cleanup();vi.mocked(executeTool).mockClear();vi.mocked(streamChat).mockClear();vi.mocked(readWorkspace).mockResolvedValue(parseWorkspace(JSON.parse(JSON.stringify(saved))));
  await start();await screen.findByText('Историческое ошибочное сообщение: нет веб-инструментов.');expect(screen.getAllByText('Welcome to Python.org').length).toBeGreaterThan(0);
  expect(executeTool).not.toHaveBeenCalled();expect(streamChat).not.toHaveBeenCalled();
 });
});


function mockChatCommand(){let turn=0;vi.mocked(streamChat).mockImplementation(async function*(params){if(String(params.messages[0]?.content).includes('Предложи ОДНУ'))yield {type:'content',text:turn++===0?JSON.stringify({done:false,message:'Проверка',command:'Get-Location',shell:'powershell',scope:'host'}):JSON.stringify({done:true,message:'Проверено'})};else yield {type:'content',text:'Фактический результат терминала'};});vi.mocked(codingNative.codePrepareCommand).mockResolvedValue({id:'chat-grant',root:'C:/fixture',command:'Get-Location',shell:'powershell',scope:'host',timeout:60,needsApproval:true,approved:false});vi.mocked(codingNative.codeApproveCommand).mockResolvedValue();vi.mocked(codingNative.codeRun).mockResolvedValue({code:0,status:'completed',stdout:'C:/fixture',stderr:'',truncated:false,elapsedMs:1});}

describe('daily workspace workflows', () => {
  it('renders an actual dabsteb-ui tool result once in the message and leaves the right workspace closed',async()=>{
    const doc={version:1,title:'Бюджет в ответе',state:{income:65000,expenses:45000},computed:{balance:'income-expenses'},components:[{type:'input',label:'Расходы',bind:'expenses'},{type:'calculation',label:'Остаток',value:{ref:'balance'},format:'currency'}]};
    let turn=0;vi.mocked(streamChat).mockImplementation(async function*(){if(turn++===0)yield {type:'tool_calls',text:'',toolCalls:[{id:'ui-proof',type:'function',function:{name:'dabsteb-ui',arguments:JSON.stringify({document:JSON.stringify(doc)})}}]};else yield {type:'content',text:'Меняйте расходы в калькуляторе.'};});
    const user=await start();await send(user,'Сделай интерактивный калькулятор бюджета');
    await screen.findByText('Меняйте расходы в калькуляторе.');expect(screen.getAllByRole('heading',{name:'Бюджет в ответе'})).toHaveLength(1);
    expect(screen.queryByRole('complementary',{name:'История выполнения'})).toBeNull();
    expect(codingNative.codeRun).not.toHaveBeenCalled();expect(codingNative.writeNativeFile).not.toHaveBeenCalled();
    const input=screen.getByRole('spinbutton',{name:'Расходы'});await user.clear(input);await user.type(input,'51000');expect(screen.getByLabelText('Остаток').textContent?.replace(/\s/g,'')).toBe('14000₽');
  });
  it('uses the same native file approval for the Anthropic compatibility path without shell content encoding',async()=>{
    vi.mocked(legacyWorkspace).mockImplementation(()=>({...fixture(),providerId:'anthropic',model:getProvider('anthropic').defaultModel}));
    localStorage.setItem('ai-hub-settings-v20',JSON.stringify({apiKeys:{anthropic:'fixture-key'},memoryEnabled:false}));
    const content='<html>Привет ₽ $() ` &</html>'.repeat(2000);
    vi.mocked(streamChat).mockImplementation(async function*(params){yield {type:'content',text:String(params.messages[0]?.content).startsWith('Подготовь содержимое')?JSON.stringify({path:'C:/fixture/тест.html',content}):'Файл подтверждён нативной записью'};});
    const user=await start();await send(user,'Создай файл тест.html с маленькой страницей');
    await screen.findByRole('region',{name:'Подтверждение действия'});expect(codingNative.writeNativeFile).not.toHaveBeenCalled();
    expect(codingNative.prepareNativeFile).toHaveBeenCalledWith('C:/fixture','C:/fixture/тест.html',content);
    await user.click(screen.getByRole('button',{name:'Разрешить один раз'}));await screen.findByText('Файл подтверждён нативной записью');
    expect(codingNative.writeNativeFile).toHaveBeenCalledTimes(1);expect(codingNative.codeRun).not.toHaveBeenCalled();expect(executeTool).not.toHaveBeenCalled();
  });
  it('answers capabilities directly with search enabled and keeps search available for the next factual question', async () => {
    const user = await start();
    await user.click(screen.getByRole('button', { name: 'Поиск в интернете' }));
    await send(user, 'что ты умеешь?'); await screen.findByText('Проверенный ответ');
    expect(executeTool).not.toHaveBeenCalled(); expect(streamChat).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Поиск не удался')).toBeNull();
    expect(screen.getByRole('button', { name: 'Поиск в интернете' }).getAttribute('aria-pressed')).toBe('true');
  });
  it('passes the actual chosen reasoning mode to the model and remembers it separately per model', async () => {
    localStorage.setItem('ai-hub-settings-v20',JSON.stringify({apiKeys:{polza:'test-key',openai:'direct-test-key'}}));
    const provider = getProvider('polza');
    vi.mocked(discoverReasoning).mockImplementation(async (selected, model) => selected.id === 'polza' ? polzaCapability(provider, model, { id: model, top_provider: { name: 'fixture', supported_parameters: ['reasoning'], capabilities: { reasoning_effort: { status: 'supported', values: ['none', 'low', 'max'] } } } }) : null);
    const user = await start(); await screen.findByRole('option', { name: 'Максимальное · max' });
    await user.selectOptions(screen.getByLabelText('Режим мышления'), 'max');
    await send(user, 'Реши задачу'); await screen.findByText('Проверенный ответ');
    expect(vi.mocked(streamChat).mock.calls.at(-1)![0].reasoning?.choice).toBe('max');
    expect(JSON.parse(localStorage.getItem('ai-hub-settings-v20')!).reasoningPreferences[JSON.stringify(['polza', provider.defaultModel])].choice).toBe('max');
    await user.click(screen.getByRole('button', { name: 'Выбрать модель' })); await user.click(screen.getByRole('button', { name: /^gpt-4o/ }));
    expect((screen.getByLabelText('Режим мышления') as HTMLSelectElement).value).toBe('auto');
    await user.click(screen.getByRole('button', { name: 'Выбрать модель' })); await user.click(screen.getByRole('button', { name: new RegExp('^'+provider.defaultModel.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')) }));
    await waitFor(() => expect((screen.getByLabelText('Режим мышления') as HTMLSelectElement).value).toBe('max'));
  });
  it('attaches a coding folder and transfers file context to a new message without replacing existing conversation', async () => {
    vi.mocked(chooseDirectory).mockResolvedValue('C:\\fixture');
    vi.mocked(codingNative.codeList).mockResolvedValue([{ name: 'a.ts', path: 'a.ts', directory: false, size: 4 }]);
    vi.mocked(codingNative.codeRead).mockImplementation(async (_root, path) => path === 'package.json' ? '{}' : 'export const answer = 42;');
    vi.mocked(codingNative.codeRules).mockResolvedValue([]);
    const user = await start(); await user.click(screen.getByRole('button', { name: 'DabsteB Code' }));
    await user.click(await screen.findByRole('button', { name: 'Открыть папку' }));
    await user.click(await screen.findByRole('button', {name:'Файлы'})); await user.click(await screen.findByRole('button', { name: 'a.ts' }));
    await user.click(await screen.findByRole('button', { name: 'Контекст в чат' }));
    expect(screen.getByText('Контекст из проекта · новое сообщение')).toBeTruthy();
    expect(screen.getByText('Расскажи о Луне')).toBeTruthy();
    const consent=screen.queryByRole('checkbox',{name:/Разрешаю передать материалы/});if(consent)await user.click(consent);
    await user.click(screen.getByRole('button', { name: 'Отправить сообщение' })); await screen.findByText('Проверенный ответ');
    const messages = vi.mocked(streamChat).mock.calls.at(-1)![0].messages;
    expect(requestText(vi.mocked(streamChat).mock.calls.at(-1)![0])).toContain('export const answer = 42;');
    expect(JSON.stringify(messages)).toContain('Расскажи о Луне');
    expect(codingNative.codeRead).not.toHaveBeenCalledWith('C:\\fixture', 'other/secret');
  });
  it('includes project knowledge without leaking another project or injecting an answer style', async () => {
    const user = await start();
    expect(screen.queryByRole('combobox', { name: 'Стиль ответа' })).toBeNull();
    await send(user, 'Как далеко?'); await screen.findByText('Проверенный ответ');
    const context = requestText(vi.mocked(streamChat).mock.calls[0][0]);
    expect(context).toContain('384400'); expect(context).toContain('Отвечай для астрономов');
    expect(context).not.toContain('Объясняй постепенно'); expect(context).not.toContain('Секрет другого проекта');
  });
  it('creates a new project and a chat inside it', async () => {
    const user = await start();
    await user.click(screen.getByRole('button', { name: 'Новый проект' }));
    const name = screen.getByRole('textbox', { name: 'Название проекта' }); await user.clear(name); await user.type(name, 'Книга');
    await user.type(screen.getByRole('textbox', { name: 'Инструкции проекта' }), 'Пиши как редактор');
    await user.click(screen.getByRole('button', { name: 'Сохранить проект' }));
    await screen.findByRole('heading', { name: 'Книга' });
    await send(user, 'Предложи оглавление'); await screen.findByText('Проверенный ответ');
    expect(requestText(vi.mocked(streamChat).mock.calls[0][0])).toContain('Пиши как редактор');
  });
  it('finds a chat by body text using Ctrl+K and opens the matching project scope', async () => {
    const user = await start();
    await user.keyboard('{Control>}k{/Control}');
    const dialog = await screen.findByRole('dialog', { name: 'Поиск по истории' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Найти чат' }), 'единорог');
    await user.click(within(dialog).getByRole('button', { name: /Старый диалог/ }));
    expect(screen.queryByRole('dialog')).toBeNull(); expect(screen.getByText('Спрятанный единорог')).toBeTruthy();
    expect(screen.queryByText('Original')).toBeNull();
  });
  it('archives and restores a chat without deleting its conversation', async () => {
    const user = await start();
    await user.click(screen.getByRole('button', { name: 'Действия: Первый диалог' }));
    await user.click(screen.getByRole('button', { name: 'В архив' }));
    expect(screen.queryByRole('button', { name: 'Действия: Первый диалог' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Архив' }));
    await user.click(await screen.findByRole('button', { name: 'Восстановить Первый диалог' }));
    await user.click(screen.getByRole('button', { name: 'Закрыть историю' }));
    expect(screen.getByRole('button', { name: 'Действия: Первый диалог' })).toBeTruthy();
    expect(screen.getByText('Original')).toBeTruthy();
  });
  it('forks a response and keeps the original conversation unchanged', async () => {
    const user = await start(); await user.click(screen.getByRole('button', { name: 'Создать ветку диалога' }));
    expect(screen.getByText('Ветка диалога')).toBeTruthy();
    await send(user, 'Продолжи в ветке'); await screen.findByText('Проверенный ответ');
    await waitFor(() => {
      const saved = vi.mocked(writeWorkspace).mock.calls.at(-1)?.[0];
      expect(Object.keys(saved?.chats || {})).toHaveLength(3);
      expect(saved?.chats.c1.messages).toHaveLength(2);
      expect(Object.values(saved!.chats).find(chat => chat.parent)?.messages).toHaveLength(4);
    });
  });
  it('edits an HTML artifact independently and renders it inside a scriptless sandbox', async () => {
    const user = await start(); await user.click(screen.getByRole('button', { name: 'Открыть ответ в артефактах' }));
    let frame = screen.getByTitle('Предпросмотр HTML'); expect(frame.getAttribute('sandbox')).toBe('');
    expect(frame.getAttribute('srcdoc')).toContain('<h1>Original</h1>');
    await user.click(screen.getByRole('button', { name: 'Редактор' }));
    const editor = screen.getByRole('textbox', { name: 'Редактор артефакта' }); await user.clear(editor); await user.type(editor, '<h1>Edited</h1>');await user.click(screen.getByRole('button',{name:'Сохранить изменения'}));
    await user.click(screen.getByRole('button', { name: 'Просмотр' }));
    frame = screen.getByTitle('Предпросмотр HTML'); expect(frame.getAttribute('srcdoc')).toContain('<h1>Edited</h1>');
    expect(screen.getByText('Original')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Закрыть артефакты' }));
    await send(user, 'Используй мою рабочую версию'); await screen.findByText('Проверенный ответ');
    expect(requestText(vi.mocked(streamChat).mock.calls[0][0])).toContain('<h1>Edited</h1>');
  });
  it('exports a chat as Markdown with the selected conversation', async () => {
    const user = await start(); await user.click(screen.getByRole('button', { name: 'Экспортировать чат' }));
    expect(saveTextFile).toHaveBeenCalledWith(expect.stringContaining('# Первый диалог'), 'chat.md');
  });
  it('shows a search failure directly without asking the model to fabricate an answer', async () => {
    const user = await start();
    vi.mocked(streamChat).mockImplementation(async function* () { yield { type: 'content', text: '["Genshin 7.2 banners", "Genshin 7.2 characters", "Genshin 7.2 release date"]' }; });
    vi.mocked(executeTool).mockResolvedValue({ ok: false, text: 'Поиск не удался', sources: [] });
    await send(user, 'Найди в интернете баннеры геншена 7.2');
    await screen.findByText(/Не удалось получить (?:доступные материалы|подходящие источники)/, {selector:'.message-text p'}); expect(streamChat).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: 'Источники ответа' })).toBeNull();
  });
  it('recalls an older chat through real history and includes a navigable chat reference', async()=>{
    const user=await start();await send(user,'Помнишь, мы говорили про единорога?');await screen.findByText('Проверенный ответ');
    const context=requestText(vi.mocked(streamChat).mock.calls[0][0]);expect(context).toContain('Спрятанный единорог');expect(context).toContain('#chat-c2');expect(executeTool).not.toHaveBeenCalled();
  });
  it('prevents file creation while planning and keeps that mode in the saved chat',async()=>{
    const user=await start();await user.click(screen.getByRole('button',{name:'Прикрепить файлы'}));await user.click(screen.getByRole('button',{name:'Режим планирования'}));await send(user,'Создай файл test.txt с содержимым: hello');await screen.findByText('Проверенный ответ');expect(executeTool).not.toHaveBeenCalled();
    const context=requestText(vi.mocked(streamChat).mock.calls[0][0]);expect(context).toContain('Режим планирования');await waitFor(()=>expect(vi.mocked(writeWorkspace).mock.calls.at(-1)?.[0].chats.c1.mode).toBe('plan'));
  });
  it('uses enabled memory but excludes it when disabled',async()=>{
    vi.mocked(legacyWorkspace).mockImplementation(()=>({...fixture(),memories:[{id:'m1',text:'Пользователь интересуется фотографией',sourceChat:'c2',updatedAt:1}]}));
    localStorage.setItem('ai-hub-settings-v20',JSON.stringify({apiKeys:{polza:'test-key'},memoryEnabled:false}));const user=await start();await send(user,'Напиши вступление');await screen.findByText('Проверенный ответ');expect(requestText(vi.mocked(streamChat).mock.calls[0][0])).not.toContain('Пользователь интересуется фотографией');
  });

  it('persists actual command execution and output in a project chat after approval',async()=>{
    vi.mocked(legacyWorkspace).mockImplementation(()=>{const value=fixture();value.projects.p1.directory='C:\\fixture';return value;});
    vi.mocked(codingNative.codeList).mockResolvedValue([]);vi.mocked(codingNative.codeRead).mockResolvedValue('{}');vi.mocked(codingNative.codeRules).mockResolvedValue([]);vi.mocked(codingNative.codeCheckpoints).mockResolvedValue([]);
    vi.mocked(codingNative.codePrepareCommand).mockResolvedValue({id:'ticket',root:'C:\\fixture',command:'Get-Location',shell:'powershell',scope:'sandbox',timeout:60,needsApproval:true,approved:false});vi.mocked(codingNative.codeApproveCommand).mockResolvedValue();
    vi.mocked(codingNative.codeRun).mockResolvedValue({code:0,stdout:'actual-command-output',stderr:'',status:'completed',elapsedMs:15,truncated:false});
    const user=await start();await user.click(screen.getByRole('button',{name:'DabsteB Code'}));const input=await screen.findByLabelText('Команда терминала');await user.clear(input);await user.type(input,'Get-Location');await user.click(screen.getByRole('button',{name:'Запустить'}));await screen.findByRole('region',{name:'Разрешение команды'});expect(codingNative.codeRun).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button',{name:'Разрешить один раз'}));await waitFor(()=>{const saved=vi.mocked(writeWorkspace).mock.calls.at(-1)?.[0];expect(Object.values(saved?.chats||{}).some(chat=>chat.executions?.[1]?.status==='completed'&&chat.toolContexts[1]?.includes('actual-command-output')&&!String(chat.messages[1]?.content).includes('actual-command-output'))).toBe(true);});
  });

 it('dispatches a natural Downloads request and supplies the actual listing to the model',async()=>{
  let turn=0;vi.mocked(streamChat).mockImplementation(async function*(){if(turn++===0)yield {type:'tool_calls',text:'',toolCalls:[{id:'files1',type:'function',function:{name:'list_files',arguments:JSON.stringify({path:'@downloads'})}}]};else yield {type:'content',text:'Проверенный ответ'};});
  vi.mocked(executeTool).mockResolvedValue({ok:true,text:'C:/Users/Fixture/Downloads\nexample.txt',sources:[]});const user=await start();await send(user,'можешь посмотреть что находится в папке загрузки');await screen.findByText('Проверенный ответ');
  expect(executeTool).toHaveBeenCalledWith('list_files',{path:'@downloads'},null,expect.anything(),expect.anything());expect(vi.mocked(streamChat).mock.calls[1][0].messages.find(message=>message.role==='tool')?.content).toContain('example.txt');
 });

 it('synthesizes completed automatic search from read evidence and answers without a second search',async()=>{
  vi.mocked(resolveRequest).mockResolvedValue({kind:'tool',tool:'web_search',args:{queries:['release evidence'],intent:'release evidence'}});
  const fact='Python Release 42 officially published today. This read source confirms the new Python release.';
  const research:ResearchReport={id:'release',mode:'smart',plan:fallbackPlan('Какая версия Python вышла сегодня?'),sources:[{id:1,url:'https://example.com/release',title:'Python Release 42',snippet:fact,readStatus:'read',quality:'secondary',score:1,retrievedAt:new Date().toISOString()}],documents:[{url:'https://example.com/release',title:'Python Release 42',text:fact,headings:[],tables:[],pages:1,status:'read',retrievedAt:new Date().toISOString()}],evidence:[{id:'release42',sourceId:1,url:'https://example.com/release',text:fact,kind:'excerpt',numbers:['42']}],images:[],videos:[],gaps:[],conflicts:[],providers:[],steps:[],status:'complete',startedAt:new Date().toISOString(),finishedAt:new Date().toISOString(),requests:1,paidRequests:0};
  vi.mocked(executeTool).mockResolvedValue({ok:true,text:fact,sources:research.sources,research});
  vi.mocked(streamChat).mockImplementation(async function*(params){
    if(String(params.messages[0]?.content).includes('Extract the core search intent')){yield {type:'content',text:'["release evidence"]'};return;}
    expect(requestText(params)).toContain('Release 42 officially published');expect(requestText(params)).toContain('https://example.com/release');
    expect(params.tools?.some(tool=>tool.function.name==='web_search')).toBe(false);
    yield {type:'content',text:'Release 42 подтверждён [1](https://example.com/release)'};
  });
  const user=await start();await send(user,'Какая версия Python вышла сегодня?');await screen.findByText(/Release 42 подтверждён/);
  expect(executeTool).toHaveBeenCalledTimes(1);expect(executeTool).toHaveBeenCalledWith('web_search',expect.anything(),null,expect.anything(),expect.anything());
  expect(vi.mocked(streamChat).mock.calls.filter(([params])=>params.tools)).toHaveLength(1);
 });

 it('reads the requested URL directly and attaches only that source',async()=>{
  vi.mocked(executeTool).mockResolvedValue({ok:true,text:'Nexus page actual content',sources:[{title:'Nexus',url:'https://example.com/Nexus/',snippet:'actual content'}]});const user=await start();await send(user,'прочитай эту страницу и кратко напиши че там вообще: https://example.com/Nexus/');await screen.findByText('Проверенный ответ');
  expect(executeTool).toHaveBeenCalledWith('read_webpage',{url:'https://example.com/Nexus/'},null,expect.anything(),expect.anything());expect(streamChat).toHaveBeenCalledTimes(1);expect(screen.getByText('Источники · 1')).toBeTruthy();expect(requestText(vi.mocked(streamChat).mock.calls[0][0])).toContain('Nexus page actual content');
 });
 it('shows an actionable error instead of raw DSML tool calls',async()=>{
  const user=await start();vi.mocked(streamChat).mockImplementation(async function*(){yield {type:'content',text:'<｜｜DSML｜｜ calls> <｜｜DSML｜｜ invoke name="read_webpage">'};});await send(user,'Напиши приветствие');await screen.findByText(/Провайдер вернул служебный вызов/, {selector:'.message-text p'});expect(screen.queryByText(/<｜｜DSML/)).toBeNull();
 });

 it('creates a file from the ordinary chat only after a native command approval',async()=>{
  let turn=0;vi.mocked(streamChat).mockImplementation(async function*(){if(turn++===0)yield {type:'tool_calls',text:'',toolCalls:[{id:'html-create',type:'function',function:{name:'create_file',arguments:JSON.stringify({path:'C:/fixture/test.html',content:'<h1>Привет</h1>'})}}]};else yield {type:'content',text:'Файл подтверждён результатом записи'};});
  vi.mocked(codingNative.codeApproveCommand).mockResolvedValue();
  const user=await start();await send(user,'Создай файл на рабочем столе с названием тест.html и сделай там маленький сайтик');const region=await screen.findByRole('region',{name:'Подтверждение действия'});expect(within(region).getByText(/Новый файл C:\/fixture\/test.html/)).toBeTruthy();expect(codingNative.writeNativeFile).not.toHaveBeenCalled();await user.click(within(region).getByRole('button',{name:'Разрешить один раз'}));await screen.findByText('Файл подтверждён результатом записи');expect(codingNative.writeNativeFile).toHaveBeenCalledTimes(1);expect(codingNative.codeRun).not.toHaveBeenCalled();expect(executeTool).not.toHaveBeenCalled();expect(JSON.stringify(vi.mocked(streamChat).mock.calls.at(-1)![0].messages)).toContain('Verified');
 });
 it('creates a 240-word TXT through native API tools and does not announce or repeat creation before approval',async()=>{
  let turn=0;const content=Array(240).fill('история').join(' ');
  vi.mocked(streamChat).mockImplementation(async function*(){if(turn++===0){yield {type:'content',text:'Файл якобы создан до подтверждения'};yield {type:'tool_calls',text:'',toolCalls:[{id:'create-native',type:'function',function:{name:'create_file',arguments:JSON.stringify({path:'Z:\\test\\story.txt',content})}}]};}else yield {type:'content',text:'Файл подтверждён: 240 слов'};});
  vi.mocked(codingNative.codePrepareCommand).mockImplementation(async(root,command,shell,scope,timeout)=>({id:'native-grant',root,command,shell,scope,timeout,needsApproval:true,approved:false}));vi.mocked(codingNative.codeApproveCommand).mockResolvedValue();vi.mocked(codingNative.codeRun).mockResolvedValue({code:0,status:'completed',stdout:'{"Words":240,"Verified":true,"FullName":"story.txt"}',stderr:'',truncated:false,elapsedMs:1});
  const user=await start();await send(user,'Создай файл Z:\\test\\story.txt с историей на 200–300 слов');
  await screen.findByRole('region',{name:'Подтверждение действия'});expect(screen.queryByText('Файл якобы создан до подтверждения')).toBeNull();expect(codingNative.codeRun).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button',{name:'Разрешить один раз'}));await screen.findByText('Файл подтверждён: 240 слов');expect(codingNative.writeNativeFile).toHaveBeenCalledTimes(1);expect(codingNative.codeRun).not.toHaveBeenCalled();expect(executeTool).not.toHaveBeenCalled();
  const result=vi.mocked(streamChat).mock.calls[1][0].messages.find(message=>message.role==='tool');expect(result?.tool_call_id).toBe('create-native');expect(result?.content).toContain('Words');
 });

 it('honors rejection inside the chat without a follow-up model claiming execution',async()=>{const user=await start();mockChatCommand();await send(user,'Выполни команду Get-Location');await user.click(await screen.findByRole('button',{name:'Отклонить'}));await screen.findByText(/Команда отклонена и не выполнялась/,{selector:'.message-text p'});expect(codingNative.codeRun).not.toHaveBeenCalled();expect(streamChat).toHaveBeenCalledTimes(1);expect(codingNative.codeApproveCommand).toHaveBeenCalledWith('chat-grant',false);});
 it('stops a chat waiting for approval and revokes its native ticket',async()=>{const user=await start();mockChatCommand();await send(user,'Выполни команду Get-Location');await screen.findByRole('region',{name:'Подтверждение действия'});await user.click(screen.getByRole('button',{name:'Остановить генерацию'}));await screen.findByText('Генерация остановлена.',{selector:'.message-text p'});expect(codingNative.codeRun).not.toHaveBeenCalled();expect(codingNative.codeApproveCommand).toHaveBeenCalledWith('chat-grant',false);expect(screen.queryByRole('region',{name:'Подтверждение действия'})).toBeNull();});
 it('regenerates the answer without running the command again',async()=>{const user=await start();mockChatCommand();await send(user,'Выполни команду Get-Location');await user.click(await screen.findByRole('button',{name:'Разрешить один раз'}));await screen.findByText('Фактический результат терминала');await waitFor(()=>expect(screen.queryByRole('button',{name:'Остановить генерацию'})).toBeNull());const buttons=screen.getAllByRole('button',{name:'Перегенерировать ответ'});await user.click(buttons.at(-1)!);expect(screen.getByRole('dialog',{name:'Передача материалов провайдеру'})).toBeTruthy();expect(streamChat).toHaveBeenCalledTimes(3);await user.click(screen.getByRole('button',{name:'Передать и продолжить'}));await waitFor(()=>expect(streamChat).toHaveBeenCalledTimes(4));expect(codingNative.codeRun).toHaveBeenCalledTimes(1);});

});

describe('Draft and media ownership',()=>{
  it('keeps unsent text when the selected connection cannot be used',async()=>{
    const state=fixture();
    state.chats.c1.modelSelectionIssue='BAD_CONNECTION';
    state.projects.p1.documents=[];
    vi.mocked(readWorkspace).mockResolvedValue(state);
    const user=await start();
    await send(user,'Сохрани этот черновик');
    await screen.findByText(/BAD_CONNECTION/);
    expect((screen.getByRole('textbox',{name:'Сообщение'}) as HTMLTextAreaElement).value).toBe('Сохрани этот черновик');
    expect(streamChat).not.toHaveBeenCalled();
  });

  it('does not transfer a welcome draft or consent to another project with the same document count',async()=>{
    const user=await start();
    await user.click(screen.getByRole('button',{name:'Луна'}));
    await user.type(screen.getByRole('textbox',{name:'Сообщение'}),'Приватный черновик');
    await user.click(screen.getByRole('checkbox',{name:/Разрешаю передать материалы/}));
    await user.click(screen.getByRole('button',{name:'Приватный'}));
    expect((screen.getByRole('textbox',{name:'Сообщение'}) as HTMLTextAreaElement).value).toBe('');
    expect((screen.getByRole('checkbox',{name:/Разрешаю передать материалы/}) as HTMLInputElement).checked).toBe(false);
  });

  it('protects an unsent follow-up from the automatic switch to a new branch',async()=>{
    const user=await start();
    const composer=screen.getByRole('textbox',{name:'Сообщение'}) as HTMLTextAreaElement;
    await user.type(composer,'Черновик ответа');
    await user.click(screen.getByRole('button',{name:'Перегенерировать ответ'}));
    expect(await screen.findByText(/Сначала отправьте или уберите черновик/)).toBeTruthy();
    expect(composer.value).toBe('Черновик ответа');
    expect(streamChat).not.toHaveBeenCalled();
  });

  async function beginImage(){
    const user=await start();
    let finish!:(r:Response)=>void;
    const pending=new Promise<Response>(resolve=>{finish=resolve;});
    vi.mocked(request).mockImplementation(async url=>String(url).includes('images/generations')?pending:Response.json({data:[]}));
    await user.click(screen.getByRole('button',{name:'Прикрепить файлы'}));
    await user.click(screen.getByText('Генерация фото'));
    await user.type(screen.getByLabelText('Описание'),'demo request');
    await user.click(screen.getByText('Создать'));
    await user.click(screen.getByLabelText('Закрыть генерацию'));
    return {user,finish};
  }

  it('asks where to keep a completed image if its source was deleted',async()=>{
    const {user,finish}=await beginImage();
    await user.click(screen.getByRole('button',{name:'Действия: Первый диалог'}));
    await user.click(screen.getByRole('button',{name:'Удалить чат'}));
    await user.click(screen.getByRole('button',{name:'Удалить окончательно'}));
    finish(Response.json({data:[{b64_json:'AAAA'}]}));
    await screen.findByText(/Исходный чат генерации недоступен/);
    expect(screen.queryByAltText('Изображение 1')).toBeNull();
    await user.click(screen.getByRole('button',{name:'Добавить в текущий чат'}));
    expect(await screen.findByAltText('Изображение 1')).toBeTruthy();
    await waitFor(()=>{const state=vi.mocked(writeWorkspace).mock.calls.at(-1)?.[0];expect(state?.chats[state.activeChatId!]?.media?.[1]).toHaveLength(1);});
    const saved=vi.mocked(writeWorkspace).mock.calls.at(-1)![0];
    expect(saved.chats.c1).toBeUndefined();
    expect(saved.chats[saved.activeChatId!].media?.[1]).toHaveLength(1);
  });

  it('routes a delayed image to its source chat and restores the actual image after reopening',async()=>{
    const {user,finish}=await beginImage();
    await user.click(screen.getByRole('button',{name:'Новый чат'}));
    finish(Response.json({data:[{b64_json:'AAAA'}]}));
    await waitFor(()=>expect(vi.mocked(writeWorkspace).mock.calls.at(-1)?.[0].chats.c1.messages.at(-2)?.content).toEqual('demo request'),{timeout:2500});
    const saved=vi.mocked(writeWorkspace).mock.calls.at(-1)![0];
    expect(saved.activeChatId).not.toBe('c1');
    expect(screen.queryByAltText('Изображение 1')).toBeNull();
    const restored=parseWorkspace(JSON.parse(JSON.stringify(saved)));
    expect(restored.chats.c1.media?.[3]).toEqual(['data:image/png;base64,AAAA']);
    expect(exportChat(restored.chats.c1)).toContain('data:image/png;base64,AAAA');
    cleanup();
    vi.mocked(readWorkspace).mockResolvedValue({...restored,activeChatId:'c1',activeProjectId:'p1'});
    render(<App/>);
    expect((await screen.findByAltText('Изображение 1')).getAttribute('src')).toBe('data:image/png;base64,AAAA');
  });
});
