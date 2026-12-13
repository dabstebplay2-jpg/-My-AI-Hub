import {beforeEach,expect,it,vi} from 'vitest';
import {invoke,isTauri} from '@tauri-apps/api/core';
import {ChatController,type ChatControllerHost} from './chat-controller';
import {RealModelBoundary} from './real-model-boundary';
import {request} from './native';
import {DEFAULT_SETTINGS,type AppSettings,type AppState} from './types';

vi.mock('@tauri-apps/api/core',async original=>({
  ...await original<object>(),
  invoke:vi.fn(),isTauri:vi.fn(()=>true),
  Channel:class {onmessage=(_:unknown)=>{};},
}));
vi.mock('./native',async original=>({...await original<object>(),request:vi.fn()}));

const endpoint='http://127.0.0.1:19015/v1/chat/completions';
const fixture='isolated-fixture';
const input={source:'api',text:'Прочитай proof.txt и извлеки значение',attachments:[],mode:'chat',search:'off',researchMode:'smart'} as const;
const calls:Array<Record<string,unknown>>=[];
const sse=(fields:Record<string,unknown>)=>'data: '+JSON.stringify(fields)+'\n\n';

function nativeFixture(turns:string[]=[],prompt:string=input.text){
  vi.mocked(invoke).mockImplementation(async (command,args)=>{
    const values=args as Record<string,unknown>|undefined;
    if(command==='real_model_scope_info')return {endpoint,model:fixture,create:false,prompt} as never;
    if(command==='real_model_http_reserve'||command==='real_model_http_cancel')return undefined as never;
    if(command==='real_model_http_send'){
      const {url,frames,body}=values as {url:string;frames:{onmessage:(frame:unknown)=>void};body:string|null};
      const send=(content:string,type:string)=>{
        frames.onmessage({kind:'head',status:200,content_type:type});
        frames.onmessage({kind:'chunk',bytes:[...new TextEncoder().encode(content)]});
        frames.onmessage({kind:'end'});
      };
      if(url===new URL('/v1/models',endpoint).href)send(JSON.stringify({data:[{id:fixture,loaded_context_length:16384}]}),'application/json');
      else if(url===endpoint){
        calls.push(JSON.parse(body!));
        if(!turns.length)throw new Error('Unexpected model request');
        send(turns.shift()!,'text/event-stream');
      }else throw new Error('Unexpected HTTP target: '+url);
      return undefined as never;
    }
    if(command==='real_model_read'&&values?.path==='proof.txt')return 'Секрет фикстуры: 417' as never;
    throw new Error('Unexpected IPC effect: '+command);
  });
}

function disposableHost():ChatControllerHost & {state:AppState}{
  let state:AppState={providerId:'polza',model:'cloud-should-not-run',chats:{},activeChatId:null,activeProjectId:null,projects:{}};
  return {
    get state(){return state;},getState:()=>state,update:next=>{state=next(state);},
    updateChat:(id,change)=>{state={...state,chats:{...state.chats,[id]:change(state.chats[id])}};},
    settings:vi.fn(():AppSettings=>({...DEFAULT_SETTINGS,apiKeys:{polza:'fixture-auth-key'},customLocalSearch:{
      id:'external-index',name:'external',endpoint:'https://should-not-run.test',enabled:true,method:'POST',queryField:'query',responsePath:'',
    }})),
    models:vi.fn(()=>[]),reasoning:vi.fn(),directory:vi.fn(),
    onError:vi.fn(),onRunning:vi.fn(),onThinking:vi.fn(),onViewingImage:vi.fn(),onEditing:vi.fn(),
    onTerminalOutput:vi.fn(),onArtifact:vi.fn(),onRequestSettings:vi.fn(),requestExternalConsent:vi.fn(),
  };
}

beforeEach(()=>{vi.clearAllMocks();calls.length=0;});

it('blocks preflight outside the native host and when no native scope is provisioned',async()=>{
  vi.mocked(isTauri).mockReturnValueOnce(false);
  await expect(RealModelBoundary.connect()).rejects.toThrow('BLOCKED');
  expect(invoke).not.toHaveBeenCalled();
  vi.mocked(invoke).mockRejectedValueOnce('BLOCKED: no isolated fixture scope');
  await expect(RealModelBoundary.connect()).rejects.toThrow('BLOCKED');
  expect(invoke).toHaveBeenCalledExactlyOnceWith('real_model_scope_info');
  expect(request).not.toHaveBeenCalled();
});

it('runs the production provider and loop using only bound IPC and excludes ambient settings',async()=>{
  nativeFixture([
    sse({choices:[{delta:{tool_calls:[{index:0,id:'read-1',function:{name:'read_file',arguments:'{"path":"proof.txt"}'}}]},finish_reason:'tool_calls'}]})+'data: [DONE]\n\n',
    sse({choices:[{delta:{content:'Значение 417.'},finish_reason:'stop'}]})+'data: [DONE]\n\n',
  ]);
  const host=disposableHost();
  const controller=new ChatController(host,await RealModelBoundary.connect());
  const run=controller.run({...input,attachments:[]});
  if(run.status!=='ACCEPTED')throw new Error('Scoped run was not admitted');
  await run.done;
  expect(calls).toHaveLength(2);
  expect(calls[0].model).toBe(fixture);
  expect((calls[0].tools as Array<{function:{name:string}}>).map(tool=>tool.function.name).sort()).toEqual(['list_files','read_file']);
  expect(calls[1].messages).toEqual(expect.arrayContaining([expect.objectContaining({role:'tool',tool_call_id:'read-1',content:expect.stringContaining('417')})]));
  expect(request).not.toHaveBeenCalled();
  expect(host.settings).not.toHaveBeenCalled();
  expect(host.directory).not.toHaveBeenCalled();
  expect(host.requestExternalConsent).not.toHaveBeenCalled();
  const chat=Object.values(host.state.chats)[0];
  expect(chat.executions?.[1]?.status).toBe('completed');
  expect(chat.messages.at(-1)?.content).toBe('Значение 417.');
});

it('rejects unsolicited local-search, external HTTP, and commands before any effect',async()=>{
  const names=['local_search','web_search','read_webpage','run_command','create_file'];
  nativeFixture([
    sse({choices:[{delta:{tool_calls:names.map((name,index)=>({
      index,id:'blocked-'+index,function:{name,arguments:'{}'},
    }))},finish_reason:'tool_calls'}]})+'data: [DONE]\n\n',
    sse({choices:[{delta:{content:'Инструменты недоступны.'},finish_reason:'stop'}]})+'data: [DONE]\n\n',
  ],'/tool external-index run');
  const host=disposableHost();
  const controller=new ChatController(host,await RealModelBoundary.connect());
  const run=controller.run({...input,attachments:[],text:'/tool external-index run'});
  if(run.status!=='ACCEPTED')throw new Error('Scoped run was not admitted');
  await run.done;
  expect(calls).toHaveLength(2);
  expect(vi.mocked(invoke).mock.calls.map(([name])=>name).every(name=>name==='real_model_scope_info'||name.startsWith('real_model_http_'))).toBe(true);
  expect(request).not.toHaveBeenCalled();
  expect(host.settings).not.toHaveBeenCalled();
  const chat=Object.values(host.state.chats)[0];
  expect(chat.executions?.[1]?.status).toBe('partial');
  expect(chat.executions?.[1]?.events.filter(event=>event.type==='tool').map(event=>event.status)).toEqual(names.map(()=>'error'));
});

it('blocks a different prompt before generating or opening a chat',async()=>{
  nativeFixture();
  const host=disposableHost();
  const controller=new ChatController(host,await RealModelBoundary.connect());
  const run=controller.run({...input,attachments:[],text:'Unsanctioned input'});
  if(run.status!=='ACCEPTED')throw new Error('Scoped run was not admitted');
  await run.done;
  expect(host.onError).toHaveBeenCalledWith(expect.stringContaining('BLOCKED'));
  expect(calls).toHaveLength(0);
  expect(host.state.chats).toEqual({});
});

it('blocks Ollama metadata failure without warming the model or falling back',async()=>{
  const local='http://127.0.0.1:19015';
  const urls:string[]=[];
  vi.mocked(invoke).mockImplementation(async (command,args)=>{
    if(command==='real_model_scope_info')return {endpoint:local+'/api/chat',model:fixture,create:false,prompt:input.text} as never;
    if(command==='real_model_http_reserve')return undefined as never;
    if(command!=='real_model_http_send')throw new Error('Unexpected '+command);
    const {url,method,frames,body}=args as {url:string;method:string;frames:{onmessage:(frame:unknown)=>void};body:string|null};
    urls.push(url);
    const tags=url===local+'/api/tags';
    if(!tags){
      expect(url).toBe(local+'/api/show');
      expect(method).toBe('POST');
      expect(JSON.parse(body!)).toEqual({model:fixture});
    }
    frames.onmessage({kind:'head',status:tags?200:500,content_type:'application/json'});
    frames.onmessage({kind:'chunk',bytes:[...new TextEncoder().encode(JSON.stringify(tags?{models:[{name:fixture}]}:{error:'fixture metadata unreadable'}))]});
    frames.onmessage({kind:'end'});
    return undefined as never;
  });
  await expect(RealModelBoundary.connect()).rejects.toThrow('BLOCKED: local model metadata HTTP 500');
  expect(urls).toEqual([local+'/api/tags',local+'/api/show']);
  expect(request).not.toHaveBeenCalled();
});
