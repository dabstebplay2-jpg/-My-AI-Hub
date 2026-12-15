import { readFileSync } from 'node:fs';
import { beforeEach,describe,expect,it,vi } from 'vitest';
import { ChatController,DIRECT_SEARCH,type ChatControllerHost,type ChatRunInput,type ComposerEdit,type ApprovalLifecycle } from './chat-controller';
import { newChat } from './workspace';
import { request } from './native';
import { resolveRequest } from './auto-route';
import { legacyExecution,newExecution,type ExecutionEvent } from './execution';
import { DEFAULT_SETTINGS,type AppSettings,type AppState } from './types';
import { streamChat } from './providers/openai-compatible';
import { analyzeIntent } from './intent';
import { systemTime } from './time-context';
import * as codingNative from './coding-native';
import { prepareChatEnvironment } from './chat-terminal';
import type { TaskIntent } from './intent';


vi.mock('./native',async original=>({...await original<object>(),request:vi.fn()}));
vi.mock('./providers/openai-compatible',async original=>({...await original<object>(),streamChat:vi.fn()}));
vi.mock('./model-capabilities',async original=>({...await original<object>(),resolveModelCapabilities:vi.fn(async()=>({adapterTools:true,toolSupport:true}))}));
vi.mock('./coding-native',()=>({codeList:vi.fn(),codeRead:vi.fn(),codeSearch:vi.fn(),codeRules:vi.fn(),codeApply:vi.fn(),codeRestore:vi.fn(),codeCheckpoints:vi.fn(),codeRun:vi.fn(),codeCancel:vi.fn(),codeGit:vi.fn(),codeAccessStatus:vi.fn(),codeSetAccess:vi.fn(),codePrepareCommand:vi.fn(),codeApproveCommand:vi.fn(),prepareNativeFile:vi.fn(),writeNativeFile:vi.fn(),chatPrepareFile:vi.fn(),chatWriteFile:vi.fn()}));
vi.mock('./chat-terminal',async original=>({...await original<object>(),prepareChatEnvironment:vi.fn(async()=>({root:'C:/work'})),runChatTerminalTask:vi.fn()}));
vi.mock('./auto-route',async original=>({...await original<object>(),resolveRequest:vi.fn(async()=>({kind:'chat' as const}))}));
vi.mock('./intent',async original=>({...await original<object>(),analyzeIntent:vi.fn()}));

const intentFor=(text:string,groups:TaskIntent['groups']):TaskIntent=>({version:1,id:'intent-1',rootQuestion:text,question:text,searchTopic:'',entities:[],goal:groups.includes('files')?'local':'conversation',expected:'text',complexity:'simple',needsFreshness:false,needsTools:true,groups,noWeb:false,followUp:false,revision:1,aspects:[],clock:systemTime(),updatedAt:new Date().toISOString()});

function makeHost(settings?:Partial<AppSettings>){
  let state:AppState={providerId:'polza',model:'test-model',chats:{},activeChatId:null,activeProjectId:null,projects:{}};
  const errors:(string|null)[]=[];const running:({chatId:string;index:number}|null)[]=[];const edits:(ComposerEdit|null)[]=[];
  const host:ChatControllerHost={
    getState:()=>state,
    update:next=>{state=next(state);},
    updateChat:(id,change)=>{const chat=state.chats[id];if(chat)state={...state,chats:{...state.chats,[id]:change(chat)}};},
    settings:()=>({...DEFAULT_SETTINGS,terminalEnabled:true,enabledTools:{...DEFAULT_SETTINGS.enabledTools},apiKeys:{...DEFAULT_SETTINGS.apiKeys,polza:'test-key'},...settings}),
    models:()=>[],
    reasoning:()=>({cap:null,loading:false,config:{capability:null,choice:'auto'}}),
    directory:()=>'C:/work',
    onError:m=>errors.push(m),
    onRunning:run=>running.push(run),
    onThinking:()=>{},onViewingImage:()=>{},onEditing:edit=>{edits.push(edit);},onTerminalOutput:()=>{},onArtifact:()=>{},onRequestSettings:()=>{},
    requestExternalConsent:async()=>true,
  };
  return {...host,get state(){return state;},errors,running,edits};
}
async function waitIdle(host:{running:({chatId:string;index:number}|null)[]},timeout=3000){
  const start=Date.now();
  while(Date.now()-start<timeout){if(host.running.at(-1)===null)return;await new Promise(resolve=>setTimeout(resolve,10));}
  throw new Error('Задача не завершилась вовремя');
}

beforeEach(()=>{vi.resetAllMocks();vi.mocked(analyzeIntent).mockImplementation((text:string)=>intentFor(text,['files']));});

function deferred<T>(){
  let resolve!: (value:T)=>void;
  const promise=new Promise<T>(done=>{resolve=done;});
  return {promise,resolve};
}

describe('ChatController run ownership',()=>{
  const task:ChatRunInput={text:'Прочитай файл',attachments:[],search:'off',mode:'chat',researchMode:'smart',source:'api'};

  it('reserves the run during external consent and keeps its ID after approval',async()=>{
    const consent=deferred<boolean>();
    const host=makeHost();
    host.requestExternalConsent=vi.fn(()=>consent.promise);
    const controller=new ChatController(host);
    vi.mocked(streamChat).mockImplementation(async function*(){yield {type:'content',text:'Отчёт готов.'};});
    const a=controller.run(task);
    expect(a.status).toBe('ACCEPTED');
    if(a.status!=='ACCEPTED')throw new Error('A was rejected');
    const runId=a.getRunId();
    expect(runId).toBeTruthy();
    expect(controller.getActiveRunId()).toBe(runId);
    await vi.waitFor(()=>expect(host.requestExternalConsent).toHaveBeenCalledTimes(1));
    const rejected=controller.run({...task,text:'B'});
    expect(rejected.status).toBe('BUSY');
    expect(rejected.getRunId()).toBeUndefined();
    rejected.cancel();
    expect(controller.isBusy()).toBe(true);
    expect(controller.getActiveRunId()).toBe(runId);
    expect(streamChat).not.toHaveBeenCalled();
    consent.resolve(true);
    await a.done;
    expect(streamChat).toHaveBeenCalledTimes(1);
    expect(Object.values(host.state.chats)[0].executions?.[1]?.id).toBe(runId);
    expect(controller.getActiveRunId()).toBeUndefined();
    expect(a.getRunId()).toBe(runId);
  });

  it('cancels pending consent and ignores a late approval while B owns the controller',async()=>{
    const consent=deferred<boolean>();
    const stream=deferred<void>();
    const host=makeHost();
    host.requestExternalConsent=vi.fn(()=>consent.promise);
    vi.mocked(streamChat).mockImplementation(async function*(){
      await stream.promise;
      yield {type:'content',text:'Только результат B'};
    });
    const controller=new ChatController(host);
    const a=controller.run(task);
    if(a.status!=='ACCEPTED')throw new Error('A was rejected');
    await vi.waitFor(()=>expect(host.requestExternalConsent).toHaveBeenCalledTimes(1));
    a.cancel();
    await a.done;
    expect(vi.mocked(host.requestExternalConsent).mock.calls[0][0].signal.aborted).toBe(true);
    expect(controller.getActiveRunId()).toBeUndefined();
    const b=controller.run({...task,text:'B',externalConsent:true});
    if(b.status!=='ACCEPTED')throw new Error('B was rejected');
    await vi.waitFor(()=>expect(streamChat).toHaveBeenCalledTimes(1));
    a.cancel();
    consent.resolve(true);
    expect(controller.getActiveRunId()).toBe(b.getRunId());
    stream.resolve();
    await b.done;
    expect(streamChat).toHaveBeenCalledTimes(1);
    const chat=Object.values(host.state.chats)[0];
    expect(chat.messages.at(-1)?.content).toBe('Только результат B');
    expect(chat.executions?.[1]?.id).toBe(b.getRunId());
    expect(chat.executions?.[1]?.status).toBe('completed');
    expect(controller.getActiveRunId()).toBeUndefined();
  });

  it('keeps ownership through synchronous completion callbacks and scopes cancellation to the old handle',async()=>{
    const host=makeHost();
    const controller=new ChatController(host);
    const stream=deferred<void>();
    vi.mocked(streamChat).mockImplementationOnce(async function*(){yield {type:'content',text:'A'};});
    vi.mocked(streamChat).mockImplementationOnce(async function*(params){
      await stream.promise;
      params.signal?.throwIfAborted();
      yield {type:'content',text:'B'};
    });
    const a=controller.run({...task,externalConsent:true});
    if(a.status!=='ACCEPTED')throw new Error('A was rejected');
    const onRunning=host.onRunning;
    host.onRunning=run=>{
      onRunning(run);
      if(run!==null)return;
      expect(controller.getActiveRunId()).toBe(a.getRunId());
      a.cancel();
      expect(controller.run(task).status).toBe('BUSY');
    };
    await a.done;
    const first=Object.values(host.state.chats)[0].executions?.[1];
    expect(first?.status).toBe('completed');
    expect(host.errors.filter(Boolean)).toEqual([]);
    host.onRunning=onRunning;
    const b=controller.run({...task,text:'B',externalConsent:true});
    if(b.status!=='ACCEPTED')throw new Error('B was rejected');
    a.cancel();
    expect(controller.getActiveRunId()).toBe(b.getRunId());
    stream.resolve();
    await b.done;
    expect(streamChat).toHaveBeenCalledTimes(2);
    expect(Object.values(host.state.chats).find(chat=>chat.executions?.[1]?.id===b.getRunId())?.executions?.[1]?.status).toBe('completed');
    expect(controller.getActiveRunId()).toBeUndefined();
  });
});

describe('ChatController transport independence',()=>{
  it('has no React, DOM or Tauri window imports',()=>{
    const source=readFileSync(new URL('./chat-controller.ts',import.meta.url),'utf8');
    expect(source).not.toMatch(/from ['"][^'"]*react/i);
    expect(source).not.toMatch(/@tauri-apps\/api\/window|@tauri-apps\/plugin/);
    expect(source).not.toMatch(/document\.|window\./);
    expect(DIRECT_SEARCH.test('/search документация python')).toBe(true);
  });
  it('fans out identical execution events to every subscriber',async()=>{
    vi.mocked(streamChat).mockImplementation(async function*(){yield {type:'content',text:'Привет от ядра.'};});
    const host=makeHost();const controller=new ChatController(host);
    const first:ExecutionEvent[]=[];const second:ExecutionEvent[]=[];
    controller.onEvent(e=>first.push(e));controller.onEvent(e=>second.push(e));
    controller.run({text:'Привет',attachments:[],search:'off',mode:'chat',researchMode:'smart',source:'api'});
    await waitIdle(host);
    expect(first.length).toBeGreaterThan(0);expect(first.map(e=>e.id)).toEqual(second.map(e=>e.id));
    const chat=Object.values(host.state.chats)[0];
    expect(chat?.messages.at(-1)?.content).toContain('Привет от ядра.');
  });
  it('cancel terminates a run and reports it as stopped',async()=>{
    vi.mocked(streamChat).mockImplementation(async function*(params:import('./providers/openai-compatible').StreamParams):AsyncGenerator<import('./providers/openai-compatible').StreamChunk>{
      yield {type:'content',text:'Частичный ответ.'};
      await new Promise<never>((_,reject)=>{params.signal?.addEventListener('abort',()=>reject(params.signal!.reason||new Error('aborted')),{once:true});});
      yield {type:'content',text:'Не должно быть доставлено.'};
    });
    const host=makeHost();const controller=new ChatController(host);
    const handle=controller.run({text:'Долгая задача',attachments:[],search:'off',mode:'chat',researchMode:'smart',source:'api'});
    await new Promise(resolve=>setTimeout(resolve,0));
    handle.cancel();
    await waitIdle(host);
    expect(host.running.at(-1)).toBeNull();
    const chat=Object.values(host.state.chats)[0];
    expect(chat?.executions?.[1]?.status).toBe('stopped');
  });
});

describe('Approval Broker',()=>{
  const approvalRun: ChatRunInput = {
    text: 'Выполни команду echo hi', attachments: [], search: 'off', mode: 'chat',
    researchMode: 'smart', source: 'telegram', externalConsent: true,
  };

  beforeEach(()=>{
    vi.mocked(analyzeIntent).mockImplementation((text:string)=>intentFor(text,['files']));
    vi.mocked(prepareChatEnvironment).mockResolvedValue({root:'C:/work'} as never);
    vi.mocked(codingNative.codePrepareCommand).mockResolvedValue({id:'ticket-1',root:'C:/work',command:'echo hi',shell:'powershell',scope:'host',operation:'command',timeout:60,needsApproval:true,approved:false});
    vi.mocked(codingNative.codeApproveCommand).mockResolvedValue(undefined);
    vi.mocked(codingNative.codeRun).mockResolvedValue({status:'completed',code:0,stdout:'hi',stderr:'',truncated:false,elapsedMs:12});
    let streamCalls=0;
    vi.mocked(streamChat).mockImplementation(async function*():AsyncGenerator<import('./providers/openai-compatible').StreamChunk>{
      streamCalls++;
      if(streamCalls===1){yield {type:'tool_calls',text:'',toolCalls:[{id:'call-1',type:'function',function:{name:'run_command',arguments:JSON.stringify({command:'echo hi',shell:'powershell',scope:'host'})}}]};return;}
      yield {type:'content',text:'Готово.'};
    });
  });
  it('delivers one request to every sink and resolves it exactly once',async()=>{
    const host=makeHost();const controller=new ChatController(host);
    const desktop:ApprovalLifecycle[]=[];const telegram:ApprovalLifecycle[]=[];
    controller.onApproval(l=>desktop.push(l));
    controller.onApproval(l=>telegram.push(l));
    controller.run(approvalRun);
    await vi.waitFor(async()=>{if(desktop.some(l=>l.kind==='open'))return;throw new Error('no approval yet');});
    const open=desktop.find(l=>l.kind==='open');
    expect(controller.resolveApproval(open!.requestId,true)).toBe(true);
    await waitIdle(host);
    expect(telegram.some(l=>l.kind==='open'&&l.ticket.id==='ticket-1')).toBe(true);
    expect(desktop.find(l=>l.kind==='close')?.decision).toBe(true);
    expect(codingNative.codeApproveCommand).toHaveBeenCalledWith('ticket-1',true);
    expect(controller.resolveApproval('ticket-1',false)).toBe(false);
  });

  it.each([true, false])('accepts a synchronous %s decision inside an open listener', async (firstDecision) => {
    const host = makeHost();
    const controller = new ChatController(host);
    const first: ApprovalLifecycle[] = [];
    const second: ApprovalLifecycle[] = [];
    const accepted: boolean[] = [];
    controller.onApproval(event => {
      first.push(event);
      if (event.kind === 'open') accepted.push(controller.resolveApproval(event.requestId, firstDecision));
    });
    controller.onApproval(event => {
      second.push(event);
      if (event.kind === 'open') accepted.push(controller.resolveApproval(event.requestId, !firstDecision));
    });

    const run = controller.run(approvalRun);
    try {
      await vi.waitFor(() => expect(accepted).toHaveLength(2));
      expect(accepted).toEqual([true, false]);
      await waitIdle(host);
    } finally {
      run.cancel();
    }

    expect(first).toEqual([
      expect.objectContaining({kind: 'open', requestId: 'ticket-1'}),
      {kind: 'close', requestId: 'ticket-1', decision: firstDecision},
    ]);
    expect(second).toEqual(first);
    expect(codingNative.codeApproveCommand).toHaveBeenCalledTimes(1);
    expect(codingNative.codeApproveCommand).toHaveBeenCalledWith('ticket-1', firstDecision);
    expect(codingNative.codeRun).toHaveBeenCalledTimes(firstDecision ? 1 : 0);
  });

  it('expires only after 300 seconds and rejects a late decision', async () => {
    const host = makeHost();
    const controller = new ChatController(host);
    const events: ApprovalLifecycle[] = [];
    const opened = new Promise<void>(resolve => {
      controller.onApproval(event => {
        events.push(event);
        if (event.kind === 'open') resolve();
      });
    });
    vi.useFakeTimers();
    try {
      controller.run(approvalRun);
      await opened;
      expect(events).toEqual([expect.objectContaining({kind: 'open', requestId: 'ticket-1'})]);

      await vi.advanceTimersByTimeAsync(299_999);
      expect(events).toHaveLength(1);
      expect(codingNative.codeApproveCommand).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(events.slice(1)).toEqual([{kind: 'close', requestId: 'ticket-1'}]);
      expect(controller.resolveApproval('ticket-1', true)).toBe(false);
      expect(codingNative.codeApproveCommand).toHaveBeenCalledTimes(1);
      expect(codingNative.codeApproveCommand).toHaveBeenCalledWith('ticket-1', false);
      expect(codingNative.codeRun).not.toHaveBeenCalled();
    } finally {
      controller.cancel();
      vi.useRealTimers();
    }
  });

  it('rejects an approval request when the run is cancelled while pending', async () => {
    const host = makeHost();
    const controller = new ChatController(host);
    const events: ApprovalLifecycle[] = [];
    controller.onApproval(event => events.push(event));
    const run = controller.run(approvalRun);
    await vi.waitFor(() => expect(events).toEqual([expect.objectContaining({kind: 'open', requestId: 'ticket-1'})]));

    run.cancel();
    expect(controller.resolveApproval('ticket-1', true)).toBe(false);
    await waitIdle(host);

    expect(events.slice(1)).toEqual([{kind: 'close', requestId: 'ticket-1'}]);
    expect(codingNative.codeApproveCommand).toHaveBeenCalledTimes(1);
    expect(codingNative.codeApproveCommand).toHaveBeenCalledWith('ticket-1', false);
    expect(codingNative.codeRun).not.toHaveBeenCalled();
    expect(Object.values(host.state.chats)[0]?.executions?.[1]?.status).toBe('stopped');
  });
});

describe('restored tasks and privacy',()=>{
  it('reports interrupted (non-terminal) persisted runs on restore',()=>{
    const host=makeHost();const chat=newChat(null);
    chat.messages=[{role:'user',content:'задача'},{role:'assistant',content:''}];
    chat.executions={1:newExecution()};
    host.update(previous=>({...previous,chats:{...previous.chats,[chat.id]:chat}}));
    const controller=new ChatController(host);
    expect(controller.restore()).toEqual([{chatId:chat.id,index:1,runId:chat.executions[1].id}]);
  });
  it('never offers local file tools to an external provider when the intent has no file groups',async()=>{
    vi.mocked(analyzeIntent).mockImplementation((text:string)=>intentFor(text,['web']));
    let streamCalls=0;
    vi.mocked(streamChat).mockImplementation(async function*():AsyncGenerator<import('./providers/openai-compatible').StreamChunk>{
      streamCalls++;
      if(streamCalls===1){yield {type:'tool_calls',text:'',toolCalls:[{id:'call-rf',type:'function',function:{name:'read_file',arguments:JSON.stringify({path:'C:/secret.txt'})}}]};return;}
      yield {type:'content',text:'Без чтения.'};
    });
    const host=makeHost({apiKeys:{...DEFAULT_SETTINGS.apiKeys,polza:'external-key'}});
    const controller=new ChatController(host);
    const events:ExecutionEvent[]=[];controller.onEvent(e=>events.push(e));
    controller.run({text:'Прочитай C:/secret.txt',attachments:[],search:'off',mode:'chat',researchMode:'smart',source:'telegram'});
    await waitIdle(host);
    // Инструмент не был даже предложен модели: файловый доступ недостижим.
    const refused=events.find(event=>event.payload.error?.includes('Инструмент не предложен модели или выключен: read_file'));
    expect(refused,JSON.stringify(events.map(e=>({t:e.type,s:e.status,e:e.payload.error?.slice(0,80)})))).toBeTruthy();
  });
  it('stops before any tool when the user declines the external consent',async()=>{
    vi.mocked(analyzeIntent).mockImplementation((text:string)=>intentFor(text,['files']));
    const declinedHost=makeHost();
    declinedHost.requestExternalConsent=async()=>false;
    const controller=new ChatController(declinedHost);
    const events:ExecutionEvent[]=[];controller.onEvent(e=>events.push(e));
    controller.run({text:'Прочитай файл отчёта',attachments:[],search:'off',mode:'chat',researchMode:'smart',source:'telegram'});
    await vi.waitFor(async()=>{if(declinedHost.edits.length)return;throw new Error('editing not saved');});
    // Ни одного вызова модели/инструмента: задача остановлена на согласии.
    expect(events.some(event=>event.type==='tool'||event.type==='model')).toBe(false);
    expect(streamChat).not.toHaveBeenCalled();
  });
});

describe('Chat history, consent and local requests',()=>{
  const task:ChatRunInput={text:'Привет!',attachments:[],search:'off',mode:'chat',source:'ui',researchMode:'smart'};
  beforeEach(async()=>{
    const actual=await vi.importActual<typeof import('./intent')>('./intent');
    vi.mocked(analyzeIntent).mockImplementation(actual.analyzeIntent);
    vi.mocked(streamChat).mockImplementation(async function*(){yield {type:'content',text:'Ответ получен.'};});
  });

  async function submit(host:ReturnType<typeof makeHost>,options:Partial<ChatRunInput>={}){
    const run=new ChatController(host).run({...task,...options});
    if(run.status!=='ACCEPTED') throw new Error(run.status);
    await run.done;
    return run.submitted;
  }

  it('retains the original continuation and user edits when a regenerated answer fails',async()=>{
    const host=makeHost();
    const chat=newChat();
    chat.messages=[{role:'user',content:'Как дела?'},{role:'assistant',content:'Отлично.'},
      {role:'user',content:'FUTURE_QUESTION'},{role:'assistant',content:'FUTURE_ANSWER'}];
    chat.artifactEdits={'3:text':'MANUAL_EDIT'};
    chat.dynamicValues={'3:ui:1':{x:'FUTURE_VALUE'}};
    host.state.chats[chat.id]=chat;
    host.state.activeChatId=chat.id;
    const saved=structuredClone(chat);
    vi.mocked(streamChat).mockImplementation(async function*(){throw new Error('test failure');});
    expect(await submit(host,{text:'Как дела?',regenerate:true,editIndex:0})).toBe(true);
    const branch=host.state.chats[host.state.activeChatId!];
    expect(host.state.chats[chat.id]).toEqual(saved);
    expect(branch.parent).toEqual({chatId:chat.id,messageIndex:1});
    expect(branch.messages).toHaveLength(2);
    expect(branch.artifactEdits).toEqual({});
    expect(branch.dynamicValues).toEqual({});
    expect(streamChat).toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(streamChat).mock.calls[0][0])).not.toMatch(/FUTURE_|MANUAL_EDIT/);
  });

  it('asks before forwarding legacy terminal output, and keeps the message unsent if refused',async()=>{
    const host=makeHost();
    const chat=newChat();
    chat.messages=[{role:'user',content:'Запусти команду'},{role:'assistant',content:'Готово.'}];
    chat.steps[1]=[{kind:'action',text:'Запуск (host): example'},{kind:'observation',text:'LOCAL_MARKER'}];
    chat.toolContexts[1]='LOCAL_MARKER';
    chat.executions={1:legacyExecution(chat.steps[1],chat.id,1,Date.now())!};
    host.state.chats[chat.id]=chat;
    host.state.activeChatId=chat.id;
    host.requestExternalConsent=vi.fn(async()=>false);
    expect(await submit(host)).toBe(false);
    expect(host.requestExternalConsent).toHaveBeenCalledTimes(1);
    expect(streamChat).not.toHaveBeenCalled();
    expect(host.state.chats[chat.id].messages).toHaveLength(2);
    host.requestExternalConsent=vi.fn(async()=>true);
    expect(await submit(host)).toBe(true);
    expect(JSON.stringify(vi.mocked(streamChat).mock.calls[0][0].messages)).toContain('LOCAL_MARKER');
  });

  it('asks before reading a path even if intent detection misses the files group',async()=>{
    vi.mocked(analyzeIntent).mockImplementation(text=>intentFor(text,[]));
    const host=makeHost();
    host.requestExternalConsent=vi.fn(async()=>false);
    expect(await submit(host,{text:'Прочитай README.md'})).toBe(false);
    expect(host.requestExternalConsent).toHaveBeenCalledOnce();
    expect(resolveRequest).not.toHaveBeenCalled();
    expect(streamChat).not.toHaveBeenCalled();
  });

  it('gates a file read inferred from earlier history before running a tool',async()=>{
    const host=makeHost();
    vi.mocked(analyzeIntent).mockImplementation(text=>intentFor(text,[]));
    vi.mocked(resolveRequest).mockResolvedValueOnce({kind:'tool',tool:'read_file',args:{path:'README.md'}});
    host.requestExternalConsent=vi.fn(async()=>false);
    expect(await submit(host,{text:'Сделай это сам'})).toBe(true);
    expect(host.requestExternalConsent).toHaveBeenCalledOnce();
    expect(streamChat).not.toHaveBeenCalled();
    expect(codingNative.codeRead).not.toHaveBeenCalled();
  });

  it.each(['посчитай 1+2?','посчитай 1/0'])('keeps %s local even with saved preferences',async text=>{
    const host=makeHost();
    host.state.memories=[{id:'m',text:'Я предпочитаю DEMO_PREF',sourceChat:'a',updatedAt:Date.now()}];
    expect(await submit(host,{text})).toBe(true);
    const chat=host.state.chats[host.state.activeChatId!];
    expect(chat.generationModels[1]?.model).toBe('Локальный калькулятор');
    expect(chat.messages[1].content).toBeTruthy();
    if(text.endsWith('?'))expect(chat.messages[1].content).toBe('3');
    expect(streamChat).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('reuses the recorded result of a custom POST when regenerating, without repeating the side effect',async()=>{
    const host=makeHost({customTools:[{enabled:true,id:'demo',name:'test',method:'POST',endpoint:'https://example.org/demo',queryField:'q',responsePath:''}]});
    vi.mocked(request).mockResolvedValue(Response.json({id:'CONFIRMED_ITEM'}));
    const text='/tool demo заказ';
    expect(await submit(host,{text})).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(vi.mocked(request).mock.calls[0][1]?.method).toBe('POST');
    const config=host.settings();
    host.settings=()=>({...config,customTools:[]});
    expect(await submit(host,{text,editIndex:0,regenerate:true})).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(streamChat).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(vi.mocked(streamChat).mock.calls[1][0])).toContain('CONFIRMED_ITEM');
  });
});
