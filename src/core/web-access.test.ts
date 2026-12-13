import {expect,it,vi} from 'vitest';
import {webForbidden,webPolicy} from './web-intent';
import {analyzeIntent} from './intent';
import {chatCapabilities,chatCapabilityDiagnostics,chatToolDefinitions,executeChatTool,type ChatToolRuntime} from './chat-tools';
import {DEFAULT_SETTINGS} from './types';
import {restoreExecution} from './execution';
import {createResearchRunner} from './research/session';
import {resolveRequest} from './auto-route';
const user=(content:string)=>({role:'user' as const,content});
const local='Измени только интерфейс проекта «Орбита» на Vue 3. Назови базу данных, сервер, интерфейс и порт. Ничего не ищи в интернете.';
const python='Найди официальный сайт Python с помощью веб-поиска. Открой найденную страницу, укажи её название и ссылку.';
const guide='Найди актуальные гайды по Эону Ахе из Honkai: Star Rail. Световые конусы, реликвии и F2P-команды.';
const runtime=():ChatToolRuntime=>({settings:()=>structuredClone(DEFAULT_SETTINGS),directory:null,signal:new AbortController().signal,mode:'chat',regenerate:false,searchEnabled:true,groups:new Set(['discovery']),command:vi.fn()});
it.each([python,guide,'Найди информацию о Python','Расскажи о погоде'])('does not carry a task prohibition into a new task: %s',text=>{
  expect(webForbidden(text,[user(local)])).toBe(false);
  const previous=analyzeIntent(local);expect(analyzeIntent(text,[user(local)],previous).noWeb).toBe(false);
});
it.each(['Проверь ещё раз','Я имею в виду Vue 3','А сейчас?','Продолжи'])('retains prohibition for task refinements: %s',text=>{
  expect(webForbidden(text,[user(local)])).toBe(true);
});
it('retains explicit conversation-wide prohibitions, until an explicit web request',()=>{
  const h=[user('В этом чате никогда не используй интернет.')];
  expect(webPolicy('Объясни Python',h).reason).toBe('conversation_prohibition');
  expect(webForbidden(python,h)).toBe(false);
  expect(webForbidden('сам найди',[user(local)])).toBe(false);
  expect(webForbidden('Не ищи в интернете. Найди официальный сайт Python.',h)).toBe(true);
});
it('ignores assistant claims, includes origin of prohibition and restores old chats without a sticky latch',()=>{
  const h=[user(local),user(guide),{role:'assistant' as const,content:'В окружении нет интернета.'},user(python)];
  expect(webForbidden('А сейчас?',h)).toBe(false);
  expect(webPolicy('Проверь ещё раз',[user(local)])).toMatchObject({forbidden:true,reason:'task_prohibition',messageIndex:0});
  const intent={...analyzeIntent(python),noWeb:true,groups:['discovery']};
  const run=restoreExecution({version:1,id:'old',status:'completed',startedAt:1,events:[],task:{id:'task',request:python,model:'any',provider:'any',capabilities:[],intent}})!;
  expect(run.task?.intent?.noWeb).toBe(false);
  expect(analyzeIntent(python,h,run.task?.intent).groups).toContain('web');
});
it.each(['auto','on'] as const)('discovers both web tools in %s without a terminal approval',async mode=>{
  const r=runtime();r.search=vi.fn(async()=>({ok:true,text:'real gateway',sources:[]}));r.readPage=vi.fn(async()=>({ok:true,text:'page',sources:[]}));
  const intent=analyzeIntent(python,[user(local)]);
  expect(await resolveRequest(python,mode,{model:'any',endpoint:'http://localhost'},false,[user(local)],true,intent)).not.toMatchObject({kind:'notice'});
  r.groups=new Set(intent.groups);
  const discovered=await executeChatTool('discover_tools',{group:'web'},r);
  expect(discovered.ok).toBe(true);expect(JSON.parse(discovered.text).map((t:{function:{name:string}})=>t.function.name)).toEqual(['read_webpage','web_search']);
  await executeChatTool('web_search',{queries:['Python official site']},r);await executeChatTool('read_webpage',{url:'https://www.python.org/'},r);
  expect(r.search).toHaveBeenCalledTimes(1);expect(r.readPage).toHaveBeenCalledTimes(1);expect(r.command).not.toHaveBeenCalled();
});
it('keeps page reading discoverable after the initial planner search has completed',async()=>{
  const r=runtime();r.searchEnabled=false;r.searchCompleted=true;
  const found=JSON.parse((await executeChatTool('discover_tools',{group:'web'},r)).text);
  expect(found.map((t:{function:{name:string}})=>t.function.name)).toEqual(['read_webpage']);
  expect(chatCapabilityDiagnostics(r).find(t=>t.id==='web_search')?.code).toBe('search_completed');
});
it('uses the latest raw instruction, not the concatenated task text, for research authorization',async()=>{
  const requestText='Проверь ещё раз, найди в интернете';const history=[user('Проверь документацию Python. Ничего не ищи в интернете.')];
  const task=analyzeIntent(requestText,history,analyzeIntent(history[0].content));expect(task.noWeb).toBe(false);
  const execute=vi.fn(async()=>({ok:true,text:'receipt',sources:[]}));
  const runner=createResearchRunner({question:task.question,requestText,task,history,mode:'smart',settings:()=>DEFAULT_SETTINGS,signal:new AbortController().signal,model:{model:'any',endpoint:'http://localhost'},execute,directory:null,report:vi.fn()});
  await runner(['Python documentation']);expect(execute).toHaveBeenCalledWith('web_search',expect.objectContaining({researchOptions:expect.objectContaining({requestText})}),null,expect.anything(),expect.anything());
});
it.each(['off','instruction','disabled'])('reports exact reasons rather than successful [] when %s',async kind=>{
  const r=runtime();const settings=structuredClone(DEFAULT_SETTINGS);r.settings=()=>settings;
  if(kind==='off')r.webForbidden=true;
  if(kind==='instruction'){r.webForbidden=true;r.webPolicy=webPolicy('Проверь ещё раз',[user(local)]);}
  if(kind==='disabled'){settings.enabledTools.web_search=false;settings.enabledTools.read_webpage=false;}
  const found=await executeChatTool('discover_tools',{group:'web'},r);
  expect(found.ok).toBe(false);expect(found.text).not.toBe('[]');
  const result=JSON.parse(found.text);expect(result.tools).toEqual([]);expect(result.unavailable).toHaveLength(2);
  expect(result.unavailable.every((t:{reason:string;code:string})=>t.reason&&t.code===(kind==='off'?'web_off':kind==='instruction'?'task_prohibition':'disabled_setting'))).toBe(true);
  expect(chatToolDefinitions(r).map(t=>t.function.name)).not.toContain('web_search');
  await expect(executeChatTool('web_search',{queries:['Python']},r)).rejects.toThrow('запрещён');
});
it('distinguishes registered, selected and disabled capabilities and rechecks settings',()=>{
  const r=runtime();const s=structuredClone(DEFAULT_SETTINGS);r.settings=()=>s;
  expect(chatCapabilityDiagnostics(r).find(t=>t.id==='web_search')).toMatchObject({available:true,selected:false,permission:'read-only-or-local'});
  s.enabledTools.web_search=false;
  expect(chatCapabilities(r).find(t=>t.id==='web_search')!.status()).toMatchObject({available:false,code:'disabled_setting'});
});
it('enforces settings and prohibitions in the research runner as well as LLM tools',async()=>{
  const settings=structuredClone(DEFAULT_SETTINGS);settings.enabledTools.web_search=false;settings.enabledTools.read_webpage=false;
  const execute=vi.fn();const runner=createResearchRunner({question:python,history:[user(local)],mode:'smart',settings:()=>settings,signal:new AbortController().signal,model:{model:'any',endpoint:'http://localhost'},execute,directory:null,report:vi.fn()});
  expect((await runner(['Python official'])).text).toContain('выключен');expect((await runner.readPage('https://www.python.org')).text).toContain('выключено');expect(execute).not.toHaveBeenCalled();
  const blocked=createResearchRunner({question:'Проверь ещё раз',history:[user(local)],mode:'smart',settings:()=>DEFAULT_SETTINGS,signal:new AbortController().signal,model:{model:'any',endpoint:'http://localhost'},execute,directory:null,report:vi.fn()});
  expect((await blocked.readPage('https://www.python.org')).text).toContain('запрещено');expect(execute).not.toHaveBeenCalled();
});
