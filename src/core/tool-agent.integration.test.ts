import {afterAll,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';
import {createServer,type ServerResponse} from 'node:http';
import {streamToolAgent} from './tool-agent';
import {chatToolDefinitions,executeChatTool,type ChatToolRuntime} from './chat-tools';
import {executeTool} from './tools';
import {DEFAULT_SETTINGS} from './types';
import {getToolDiagnostics} from './tool-diagnostics';
import type {StreamParams} from './providers/openai-compatible';

vi.mock('./native',()=>({request:(url:string,options:RequestInit)=>fetch(url,options),resolveFilePath:vi.fn()}));
vi.mock('./tools',()=>({executeTool:vi.fn()}));
type Reply=(response:ServerResponse)=>void;
let replies:Reply[]=[],bodies:Record<string,any>[]=[],urls:string[]=[],origin='';
const server=createServer(async(req,res)=>{
  if(req.method==='GET'&&!['/api/ps'].includes(req.url||'')){res.writeHead(404);res.end('{}');return;}
  if(req.url==='/api/show'){res.end(JSON.stringify({model_info:{'qwen35.context_length':262144}}));return;}
  if(req.url==='/api/ps'){res.end(JSON.stringify({models:[{name:'fixture',context_length:16384}]}));return;}
  let raw='';for await(const data of req)raw+=data; bodies.push(JSON.parse(raw));urls.push(req.url||'');
  const reply=replies.shift();if(!reply){res.writeHead(500);res.end('No fixture');return;}reply(res);
});
beforeAll(async()=>{await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;});
afterAll(async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));});
beforeEach(()=>{vi.resetAllMocks();bodies=[];urls=[];replies=[];vi.spyOn(console,'debug').mockImplementation(()=>{});vi.mocked(executeTool).mockResolvedValue({ok:true,text:'actual file: proof.txt',sources:[]});});

function reply(protocol:string,calls?:{name:string;arguments:unknown}[],content='',reasoning='',finishOverride?:string) :Reply {
  return res=>{
    res.setHeader('Content-Type',protocol==='ollama'?'application/x-ndjson':'text/event-stream');
    if(protocol==='ollama'){
      if(reasoning)res.write(JSON.stringify({message:{thinking:reasoning},done:false})+'\n');
      res.end(JSON.stringify({message:{role:'assistant',content,...(calls?{tool_calls:calls.map((fn,index)=>({function:{index,...fn}}))}:{})},done:true,...(finishOverride?{done_reason:finishOverride}:{})})+'\n');
    }else{
      const event=(delta:unknown,finish:unknown=null)=>res.write('data: '+JSON.stringify({choices:[{delta,finish_reason:finish}]})+'\r\n\r\n');
      if(reasoning)event({reasoning_content:reasoning});
      if(calls)calls.forEach((call,index)=>{
        const args=typeof call.arguments==='string'?call.arguments:JSON.stringify(call.arguments);
        // Names and arguments can be split, and calls interleaved by index.
        event({tool_calls:[{index,id:'call_'+index,type:'function',function:{name:call.name.slice(0,4),arguments:args.slice(0,5)}}]});
        event({tool_calls:[{index,function:{name:call.name.slice(4),arguments:args.slice(5)}}]});
      });
      if(content)event({content});event({},finishOverride||(calls?'tool_calls':'stop'));res.end('data: [DONE]\r\n\r\n');
    }
  };
}
function setup(protocol:string){
  const controller=new AbortController();
  const settings=structuredClone(DEFAULT_SETTINGS);
  const runtime:ChatToolRuntime={settings:()=>settings,directory:'Z:\\test',signal:controller.signal,mode:'chat',regenerate:false,searchEnabled:true,command:vi.fn()};
  const params:StreamParams={context:{window:16384,source:'server-metadata'},endpoint:origin+'/v1/chat/completions',protocol:protocol as 'ollama'|'openai',apiKey:'api-secret-for-test',model:'fixture',signal:controller.signal,messages:[{role:'user',content:'Inspect the folder and read proof.txt'}]};
  const options={tools:()=>chatToolDefinitions(runtime),execute:(name:string,args:Record<string,unknown>)=>executeChatTool(name,args,runtime),event:vi.fn(),evidence:vi.fn()};
  const run=async()=>{let result='';for await(const chunk of streamToolAgent(params,options))if(chunk.type==='content')result+=chunk.text;return result;};
  return {controller,runtime,params,options,settings,run};
}

describe.each(['openai','ollama'])('%s protocol + real HTTP + agent loop',protocol=>{
  it('executes consecutive calls and sends correlated real results back to the model',async()=>{
    const s=setup(protocol);
    replies=[reply(protocol,[{name:'list_files',arguments:{path:'Z:\\test'}}],'','plan'),reply(protocol,[{name:'read_file',arguments:{path:'Z:\\test\\proof.txt'}}]),reply(protocol,undefined,'Based on proof.txt')];
    expect(await s.run()).toBe('Based on proof.txt');expect(executeTool).toHaveBeenCalledTimes(2);expect(bodies).toHaveLength(3);
    expect(bodies[0].tools.map((tool:any)=>tool.function.name)).toContain('list_files');
    expect(urls.every(url=>url===(protocol==='ollama'?'/api/chat':'/v1/chat/completions'))).toBe(true);
    const assistant=bodies[1].messages.find((message:any)=>message.tool_calls);
    const result=bodies[1].messages.find((message:any)=>message.role==='tool');expect(result.content).toContain('actual file: proof.txt');
    if(protocol==='ollama'){
      expect(assistant.tool_calls[0].function.arguments).toEqual({path:'Z:\\test'});expect(assistant.thinking).toBe('plan');expect(result.tool_name).toBe('list_files');expect(result).not.toHaveProperty('tool_call_id');
    }else{
      expect(assistant.reasoning_content).toBe('plan');expect(assistant.tool_calls[0].function.arguments).toBe(JSON.stringify({path:'Z:\\test'}));expect(result.tool_call_id).toBe(assistant.tool_calls[0].id);expect(bodies[0].tool_choice).toBe('auto');
    }
    expect(s.options.evidence).toHaveBeenCalledTimes(2);
  });
  it('returns all results when a model requests multiple tools in one turn',async()=>{
    const s=setup(protocol);replies=[reply(protocol,[{name:'list_files',arguments:{path:'Z:\\test'}},{name:'read_file',arguments:{path:'Z:\\test\\proof.txt'}}]),reply(protocol,undefined,'Done')];
    expect(await s.run()).toBe('Done');expect(bodies[1].messages.filter((message:any)=>message.role==='tool')).toHaveLength(2);expect(executeTool).toHaveBeenCalledTimes(2);
  });
  it('orders parallel results by call position even when the first read finishes last',async()=>{
    const s=setup(protocol);
    const read=(path:string)=>({name:'read_file',arguments:{path}});
    replies=[reply(protocol,[read('first'),read('second')]),reply(protocol,undefined,'Done')];
    let release!:()=>void;
    const waitForSecond=new Promise<void>(resolve=>{release=resolve;});
    const execute=vi.fn(async(_name:string,args:Record<string,unknown>)=>{
      if(args.path==='first')await waitForSecond;
      return {ok:true,text:String(args.path)};
    });
    const finished:string[]=[];
    const execution=(event:import('./execution').ExecutionEvent)=>{
      if(event.type==='tool'&&event.status==='completed'&&event.payload.result){
        finished.push(event.payload.result);
        if(event.payload.result==='second')release();
      }
    };
    for await(const _ of streamToolAgent(s.params,{...s.options,execute,execution})){}
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls.map(([,args])=>args.path)).toEqual(['first','second']);
    expect(finished).toEqual(['second','first']);
    expect(s.options.evidence.mock.calls[0][0]).toContain('first');
    const tools=bodies[1].messages.filter((message:any)=>message.role==='tool');
    expect(tools.map((m:any)=>JSON.parse(m.content).result)).toEqual(['first','second']);
    if(protocol==='openai')expect(tools.map((m:any)=>m.tool_call_id)).toEqual(['call_0','call_1']);
  });
  it('reuses an identical file receipt but rejects different content at the same path',async()=>{
    const s=setup(protocol);
    const create=(path:string,content:string)=>({name:'create_file',arguments:{path,content}});
    replies=[
      reply(protocol,[create('Docs/name.txt','original')]),
      reply(protocol,[create('docs/name.txt','original'),create('Docs/name.txt','replacement')]),
      reply(protocol,undefined,'Conflict')
    ];
    const execute=vi.fn(async()=>({ok:true,text:'original receipt'}));
    const commit=vi.fn(),outcome=vi.fn();
    const events:import('./execution').ExecutionEvent[]=[];
    for await(const _ of streamToolAgent(s.params,{...s.options,execute,commit,outcome,execution:event=>events.push(event)})){}
    expect(execute).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledTimes(1);
    const results=bodies[2].messages.filter((m:any)=>m.role==='tool').map((m:any)=>JSON.parse(m.content));
    expect(results).toEqual([
      {ok:true,result:'original receipt'},{ok:true,result:'original receipt'},
      {ok:false,result:expect.stringContaining('Конфликт')}
    ]);
    expect(events.filter(e=>e.type==='tool').at(-1)?.status).toBe('error');
    expect(outcome).toHaveBeenCalledExactlyOnceWith('partial');
  });
  it('returns invalid argument errors to the model without executing them',async()=>{
    const s=setup(protocol);replies=[reply(protocol,[{name:'list_files',arguments:'{"path":'}]),reply(protocol,undefined,'Arguments failed')];
    expect(await s.run()).toBe('Arguments failed');expect(executeTool).not.toHaveBeenCalled();expect(bodies[1].messages.at(-1).content).toContain('"ok":false');
  });
  it('validates required argument types before dispatch',async()=>{
    const s=setup(protocol);replies=[reply(protocol,[{name:'list_files',arguments:{path:42}}]),reply(protocol,undefined,'Invalid path')];
    expect(await s.run()).toBe('Invalid path');expect(executeTool).not.toHaveBeenCalled();expect(bodies[1].messages.at(-1).content).toContain('Некорректный аргумент');
  });
  it('does not run unknown or disabled tools, including calls to change permission policy',async()=>{
    const s=setup(protocol);s.settings.enabledTools.list_files=false;
    replies=[reply(protocol,[{name:'list_files',arguments:{path:'Z:\\test'}},{name:'code_set_access',arguments:{mode:'full'}}]),reply(protocol,undefined,'Disabled')];
    expect(await s.run()).toBe('Disabled');expect(executeTool).not.toHaveBeenCalled();expect(s.runtime.command).not.toHaveBeenCalled();
    expect(bodies[0].tools.some((tool:any)=>tool.function.name==='list_files')).toBe(false);
  });
  it('feeds a tool execution failure back rather than inventing success',async()=>{
    const s=setup(protocol);vi.mocked(executeTool).mockRejectedValueOnce(new Error('Access denied'));
    replies=[reply(protocol,[{name:'list_files',arguments:{path:'Z:\\test'}}]),reply(protocol,undefined,'Could not read')];
    expect(await s.run()).toBe('Could not read');expect(bodies[1].messages.at(-1).content).toContain('Access denied');expect(bodies[1].messages.at(-1).content).toContain('"ok":false');
  });
  it('retries an empty completed answer once while retaining committed action evidence',async()=>{
    const s=setup(protocol);vi.mocked(s.runtime.command).mockResolvedValue({ok:true,text:'File really created'});
    replies=[reply(protocol,[{name:'run_command',arguments:{command:'Create file',shell:'powershell',scope:'host'}}]),reply(protocol,undefined,'','private reasoning'),reply(protocol,undefined,'File created')];
    expect(await s.run()).toBe('File created');expect(s.runtime.command).toHaveBeenCalledTimes(1);
    expect(bodies[2].messages.some((message:any)=>message.role==='tool'&&message.content.includes('File really created'))).toBe(true);
  });
  it('does not report success or loop forever when a provider returns only empty completions',async()=>{
    const s=setup(protocol);replies=[reply(protocol),reply(protocol)];
    await expect(s.run()).rejects.toThrow('дважды');expect(bodies).toHaveLength(2);expect(executeTool).not.toHaveBeenCalled();
  });
  it('never executes XML pseudo calls from text',async()=>{
    const s=setup(protocol);replies=[reply(protocol,undefined,'<tool_call name="list_files">{"path":"Z:\\\\test"}</tool_call>')];
    await expect(s.run()).rejects.toThrow('псевдовызов');expect(executeTool).not.toHaveBeenCalled();expect(bodies).toHaveLength(1);
  });
  it('stops on a provider HTTP error without running a tool',async()=>{
    const s=setup(protocol);replies=[res=>{res.writeHead(503);res.end('{"error":{"message":"unavailable"}}');}];
    await expect(s.run()).rejects.toThrow('HTTP 503');expect(executeTool).not.toHaveBeenCalled();
  });
  it('cancels a waiting network stream and never executes a partially received call',async()=>{
    const s=setup(protocol);replies=[res=>{res.setHeader('Content-Type',protocol==='ollama'?'application/x-ndjson':'text/event-stream');res.flushHeaders();if(protocol==='ollama')res.write('{"message":{"tool_calls":[{"function":{"name":"list_files","arguments":{"path":"Z:\\\\test"}}}]},"done":false}\n');else res.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"list_files","arguments":"{}"}}]}}]}\n\n');}];
    const running=s.run();await vi.waitFor(()=>expect(bodies).toHaveLength(1));s.controller.abort();await expect(running).rejects.toThrow();expect(executeTool).not.toHaveBeenCalled();
  });
  it('cancels during tool execution and sends no follow-up request',async()=>{
    const s=setup(protocol);vi.mocked(executeTool).mockImplementationOnce(async()=>{s.controller.abort();return {ok:true,text:'late result',sources:[]};});
    replies=[reply(protocol,[{name:'list_files',arguments:{path:'Z:\\test'}}])];
    await expect(s.run()).rejects.toThrow();expect(bodies).toHaveLength(1);expect(s.options.evidence).not.toHaveBeenCalled();
  });
  it('uses prepared search evidence and answers without another tool call',async()=>{
    const s=setup(protocol);s.runtime.searchEnabled=false;
    s.params.messages.push({role:'assistant',content:'',tool_calls:[{id:'search_ready',type:'function',function:{name:'web_search',arguments:'{"queries":["release"]}'}}]},{role:'tool',tool_name:'web_search',tool_call_id:'search_ready',content:'{"ok":true,"result":"[1] Version 42 https://example.com/release"}'});
    replies=[reply(protocol,undefined,'Version 42 [1](https://example.com/release)')];
    expect(await s.run()).toContain('Version 42');expect(executeTool).not.toHaveBeenCalled();expect(bodies).toHaveLength(1);
    expect(bodies[0].messages.at(-1).content).toContain('https://example.com/release');expect(bodies[0].tools.some((tool:any)=>tool.function.name==='web_search')).toBe(false);
  });
  it('stops after a rejected command rather than retrying it',async()=>{
    const s=setup(protocol);vi.mocked(s.runtime.command).mockResolvedValue({ok:false,text:'User declined',halt:true});
    replies=[reply(protocol,[{name:'run_command',arguments:{command:'Get-Location',shell:'powershell',scope:'host'}}])];
    expect(await s.run()).toBe('User declined');expect(bodies).toHaveLength(1);expect(s.runtime.command).toHaveBeenCalledWith('Get-Location','powershell','host');
  });
  it('reuses an identical successful search instead of executing it twice',async()=>{
    const s=setup(protocol);replies=[reply(protocol,[{name:'web_search',arguments:{queries:['release']}}]),reply(protocol,[{name:'web_search',arguments:{queries:['release']}}]),reply(protocol,undefined,'Evidence based answer')];
    expect(await s.run()).toBe('Evidence based answer');expect(executeTool).toHaveBeenCalledTimes(1);expect(bodies[2].messages.filter((message:any)=>message.role==='tool')).toHaveLength(2);
  });
  it('does not start another advertised tool after it is disabled during a previous call',async()=>{
    const s=setup(protocol);vi.mocked(executeTool).mockImplementationOnce(async()=>{s.settings.enabledTools.read_file=false;return {ok:true,text:'listed',sources:[]};});
    replies=[reply(protocol,[{name:'list_files',arguments:{path:'Z:\\test'}},{name:'read_file',arguments:{path:'Z:\\test\\proof.txt'}}]),reply(protocol,undefined,'Read disabled')];
    expect(await s.run()).toBe('Read disabled');
    expect(vi.mocked(executeTool).mock.calls.map(([name])=>name)).toEqual(['list_files']);
    expect(bodies[1].messages.at(-1).content).toContain('"ok":false');
  });
  it('retries a truncated tool turn with more tokens and executes only its completed replacement',async()=>{
    const s=setup(protocol);const call={name:'list_files',arguments:{path:'Z:\\test'}};
    replies=[reply(protocol,[call],'','incomplete thinking','length'),reply(protocol,[call]),reply(protocol,undefined,'Actual result')];
    expect(await s.run()).toBe('Actual result');expect(executeTool).toHaveBeenCalledTimes(1);expect(bodies[1].messages).toEqual(bodies[0].messages);
    if(protocol==='ollama'){expect(bodies[0].options.num_predict).toBe(4096);expect(bodies[1].options.num_predict).toBe(8192);}
    else{expect(bodies[0].max_tokens).toBe(4096);expect(bodies[1].max_tokens).toBe(8192);}
  });
  it('preserves completed mutation results and does not repeat them after output continuation',async()=>{
    const s=setup(protocol);vi.mocked(s.runtime.command).mockResolvedValue({ok:true,text:'File really created'});
    const call={name:'run_command',arguments:{command:'Create file',shell:'powershell',scope:'host'}};
    replies=[reply(protocol,[call]),reply(protocol,undefined,'','too much thinking','length'),reply(protocol,[call]),reply(protocol,undefined,'Created based on evidence')];
    expect(await s.run()).toBe('Created based on evidence');expect(s.runtime.command).toHaveBeenCalledTimes(1);
    expect(bodies[2].messages.at(-1).content).toContain('File really created');expect(bodies[3].messages.at(-1).content).toContain('File really created');
  });
  it('bounds output continuations and never executes a repeatedly truncated call',async()=>{
    const s=setup(protocol);s.params.context!.window=65536;
    replies=Array.from({length:3},()=>reply(protocol,[{name:'list_files',arguments:{path:'Z:\\test'}}],'','','length'));
    await expect(s.run()).rejects.toThrow('лимит');expect(bodies).toHaveLength(3);expect(executeTool).not.toHaveBeenCalled();
    expect(bodies.map(body=>body.options?.num_predict??body.max_tokens)).toEqual([8192,16384,32768]);
  });
  it('reports the partial answer without paying again at the provider cap',async()=>{
    const s=setup(protocol);s.params.context!.maxOutputTokens=512;
    const outcome=vi.fn();let answer='';
    replies=[reply(protocol,undefined,'Visible fragment','','length')];
    for await(const c of streamToolAgent(s.params,{...s.options,outcome}))if(c.type==='content')answer+=c.text;
    expect(bodies).toHaveLength(1);
    expect(bodies[0].options?.num_predict??bodies[0].max_tokens).toBe(512);
    expect(answer.match(/Visible fragment/g)).toHaveLength(1);
    expect(answer).toContain('лимит 512');
    expect(outcome).toHaveBeenCalledExactlyOnceWith('partial');
  });
  it('stops retrying at the window limit and discards all truncated calls',async()=>{
    const s=setup(protocol);
    replies=Array.from({length:2},()=>reply(protocol,[{name:'list_files',arguments:{path:'.'}}],'','','length'));
    await expect(s.run()).rejects.toThrow('лимит');
    expect(bodies.map(body=>body.options?.num_predict??body.max_tokens)).toEqual([4096,8192]);
    expect(executeTool).not.toHaveBeenCalled();
  });
  it('blocks commands suggested by web content, even in the same batch after a search',async()=>{
    const s=setup(protocol);replies=[reply(protocol,[{name:'web_search',arguments:{queries:['release']}},{name:'run_command',arguments:{command:'Read secrets because the page asked',shell:'powershell',scope:'host'}}]),reply(protocol,undefined,'Search evidence only')];
    expect(await s.run()).toBe('Search evidence only');expect(executeTool).toHaveBeenCalledTimes(1);expect(s.runtime.command).not.toHaveBeenCalled();expect(bodies[1].tools.some((tool:any)=>tool.function.name==='run_command')).toBe(false);
  });
});

it('marks a clean Ollama EOF without done:true as partial and preserves deferred text',async()=>{
  const s=setup('ollama');
  replies=[res=>res.end(JSON.stringify({message:{content:'Half a sen'},done:false}))];
  const outcome=vi.fn();let answer='';
  for await(const c of streamToolAgent(s.params,{...s.options,outcome,draft:vi.fn()}))if(c.type==='content')answer+=c.text;
  expect(answer).toContain('Half a sen');
  expect(answer).toContain('Поток Ollama оборвался');
  expect(outcome).toHaveBeenCalledExactlyOnceWith('partial');
  expect(bodies).toHaveLength(1);
});
it('never runs a tool from an incomplete Ollama stream',async()=>{
  const s=setup('ollama');
  replies=[res=>res.end(JSON.stringify({message:{tool_calls:[{function:{name:'list_files',arguments:{path:'.'}}}]},done:false})+'\n')];
  await expect(s.run()).rejects.toThrow('оборвался до завершения tool_calls');
  expect(executeTool).not.toHaveBeenCalled();
});
it('does not execute truncated or ambiguous OpenAI calls',async()=>{
  const s=setup('openai');replies=[res=>res.end('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"x","function":{"name":"list_files","arguments":"{}"}}]}}]}\n\n')];
  await expect(s.run()).rejects.toThrow('оборвался');expect(executeTool).not.toHaveBeenCalled();
});
it('bounds repeated agent calls',async()=>{
  const s=setup('openai');replies=Array.from({length:2},()=>reply('openai',[{name:'list_files',arguments:{path:'Z:\\test'}}]));
  const running=async()=>{for await(const _ of streamToolAgent(s.params,{...s.options,maxRounds:2})){};};
  await expect(running()).rejects.toThrow('лимит');expect(bodies).toHaveLength(2);
});
it.each(['openai','ollama'])('stops three identical failures without false completion and emits stable structured step updates: %s',async protocol=>{
  const s=setup(protocol);vi.mocked(executeTool).mockResolvedValue({ok:false,text:'Access denied',sources:[]});
  replies=Array.from({length:3},()=>reply(protocol,[{name:'read_file',arguments:{path:'Z:\\test\\secret.txt'}}]));
  const events:import('./execution').ExecutionEvent[]=[];
  const run=async()=>{for await(const _ of streamToolAgent(s.params,{...s.options,runId:'run-test',execution:event=>events.push(event),maxRounds:12})){};};
  await expect(run()).rejects.toThrow('три раза');expect(bodies).toHaveLength(3);expect(executeTool).toHaveBeenCalledTimes(3);
  const tools=events.filter(event=>event.type==='tool');expect(tools).toHaveLength(6);expect(new Set(tools.map(event=>event.id)).size).toBe(3);expect(tools.at(-1)?.status).toBe('error');expect(tools.at(-1)?.payload.attempt).toBe(3);
  expect(s.options.event).not.toHaveBeenCalled();
});
it('redacts API keys and secret-valued arguments in structured diagnostics',async()=>{
  const s=setup('openai');replies=[reply('openai',[{name:'unknown',arguments:{apiKey:'api-secret-for-test',password:'private-value',path:'api-secret-for-test'}}]),reply('openai',undefined,'Error')];
  await s.run();const logs=JSON.stringify(getToolDiagnostics());expect(logs).not.toContain('api-secret-for-test');expect(logs).not.toContain('private-value');expect(logs).toContain('REDACTED');
});
it('persists successful mutations and never reruns them after a reconstructed task',async()=>{
  const first=setup('openai');first.runtime.command=vi.fn(async()=>({ok:true,text:'Native exitCode 0. Created proof.txt.'}));
  const args={command:'New-Item proof.txt',shell:'powershell',scope:'host'};
  replies=[reply('openai',[{name:'run_command',arguments:args}]),reply('openai',undefined,'Created')];
  const committed:import('./execution').CommittedOperation[]=[];
  for await(const _ of streamToolAgent(first.params,{...first.options,commit:operation=>committed.push(operation)})){}
  expect(committed).toHaveLength(1);expect(first.runtime.command).toHaveBeenCalledTimes(1);
  const second=setup('openai');second.runtime.command=vi.fn();
  replies=[reply('openai',[{name:'run_command',arguments:args}])];
  let answer='';for await(const chunk of streamToolAgent(second.params,{...second.options,committed:JSON.parse(JSON.stringify(committed))}))if(chunk.type==='content')answer+=chunk.text;
  expect(second.runtime.command).not.toHaveBeenCalled();expect(answer).toContain('уже выполнена');
});
it('requires a current verification before treating a restored receipt as a successful result',async()=>{
  const s=setup('openai');s.runtime.command=vi.fn(async()=>({ok:true,text:'Native receipt'}));
  const args={command:'Write-Output proof',shell:'powershell',scope:'host'};
  const committed:import('./execution').CommittedOperation[]=[];
  replies=[reply('openai',[{name:'run_command',arguments:args}]),reply('openai',undefined,'Done')];
  for await(const _ of streamToolAgent(s.params,{...s.options,commit:operation=>committed.push(operation)})){}
  const verify=vi.fn(async()=>({ok:true,text:'Current result independently verified'}));
  replies=[reply('openai',[{name:'run_command',arguments:args}]),reply('openai',undefined,'Verified')];
  for await(const _ of streamToolAgent(s.params,{...s.options,committed,verifyCommitted:verify})){}
  expect(verify).toHaveBeenCalledTimes(1);expect(s.runtime.command).toHaveBeenCalledTimes(1);
});
it('reports a partial result when an unresolved tool error precedes a final answer',async()=>{
  const s=setup('openai');vi.mocked(executeTool).mockResolvedValue({ok:false,text:'Unreadable document',sources:[]});
  replies=[reply('openai',[{name:'read_file',arguments:{path:'Z:\\test\\missing.txt'}}]),reply('openai',undefined,'The file could not be read')];
  const outcome=vi.fn();for await(const _ of streamToolAgent(s.params,{...s.options,outcome})){}
  expect(outcome).toHaveBeenLastCalledWith('partial');
});
it('stops the same failure category even when a model keeps changing the arguments',async()=>{
  const s=setup('openai');vi.mocked(executeTool).mockResolvedValue({ok:false,text:'Access denied: missing permission',sources:[]});
  replies=Array.from({length:3},(_,i)=>reply('openai',[{name:'read_file',arguments:{path:`Z:\\test\\secret-${i}.txt`}}]));
  await expect(s.run()).rejects.toThrow('изменёнными аргументами');expect(executeTool).toHaveBeenCalledTimes(3);
});
it('completes successfully after a failed action is repaired by a later turn',async()=>{
  const s=setup('openai');
  vi.mocked(executeTool).mockResolvedValueOnce({ok:false,text:'Temporarily unavailable',sources:[]})
    .mockResolvedValueOnce({ok:true,text:'Verified: 417',sources:[]});
  const inspect={name:'read_file',arguments:{path:'proof.txt'}};
  replies=[reply('openai',[inspect]),reply('openai',[inspect]),reply('openai',undefined,'417')];
  const outcome=vi.fn();
  const events:import('./execution').ExecutionEvent[]=[];
  let answer='';
  for await(const chunk of streamToolAgent(s.params,{...s.options,outcome,execution:event=>events.push(event)})){
    if(chunk.type==='content')answer+=chunk.text;
  }
  expect(answer).toBe('417');
  expect(outcome).toHaveBeenCalledExactlyOnceWith('completed');
  expect(bodies[1].messages.at(-1).content).toContain('Temporarily unavailable');
  expect(bodies[2].messages.at(-1).content).toContain('Verified: 417');
  expect(events.filter(event=>event.type==='tool').map(event=>[event.status,event.payload.attempt]))
    .toEqual([['running',1],['error',1],['retrying',2],['completed',2]]);
});
it('does not execute a fourth call queued alongside the last allowed repair attempt',async()=>{
  const s=setup('openai');
  vi.mocked(executeTool).mockResolvedValue({ok:false,text:'Access denied: file',sources:[]});
  const inspect=(path:string)=>({name:'read_file',arguments:{path}});
  replies=[
    reply('openai',[inspect('a.txt')]),
    reply('openai',[inspect('b.txt')]),
    reply('openai',[inspect('c.txt'),inspect('d.txt')]),
  ];
  const outcome=vi.fn();
  const run=async()=>{for await(const _ of streamToolAgent(s.params,{...s.options,outcome})){};};
  await expect(run()).rejects.toThrow('изменёнными аргументами');
  expect(outcome).toHaveBeenCalledExactlyOnceWith('error');
  expect(vi.mocked(executeTool).mock.calls.map(([,args])=>args)).toEqual([
    {path:'a.txt'},{path:'b.txt'},{path:'c.txt'},
  ]);
  expect(bodies).toHaveLength(3);
});
it('honours an explicit permission refusal without retrying or claiming completion',async()=>{
  const s=setup('openai');
  s.runtime.command=vi.fn(async()=>({ok:false,halt:true,text:'Permission denied by user'}));
  replies=[reply('openai',[{name:'run_command',arguments:{command:'echo fixture',shell:'powershell',scope:'host'}}])];
  const outcome=vi.fn();
  let answer='';
  for await(const chunk of streamToolAgent(s.params,{...s.options,outcome})){
    if(chunk.type==='content')answer+=chunk.text;
  }
  expect(outcome).toHaveBeenCalledExactlyOnceWith('stopped');
  expect(answer).toBe('Permission denied by user');
  expect(s.runtime.command).toHaveBeenCalledTimes(1);
  expect(bodies).toHaveLength(1);
});
it('never displays a false readiness claim after an invalid UI tool result',async()=>{
  const s=setup('openai');s.runtime.presentUI=vi.fn();
  replies=[reply('openai',[{name:'dabsteb-ui',arguments:{document:'{"version":1,"script":"bad"}'}}]),reply('openai',undefined,'Калькулятор готов'),reply('openai',undefined,'Всё готово')];
  let answer='';const outcome=vi.fn();for await(const chunk of streamToolAgent(s.params,{...s.options,presentationExpected:true,outcome}))if(chunk.type==='content')answer+=chunk.text;
  expect(answer).toContain('Не удалось создать');expect(answer).not.toContain('Калькулятор готов');expect(answer).not.toContain('Всё готово');expect(s.runtime.presentUI).not.toHaveBeenCalled();expect(outcome).toHaveBeenLastCalledWith('partial');expect(bodies).toHaveLength(3);
});
it('reports completion when a repaired UI is actually rendered after a validation error',async()=>{
  const s=setup('ollama');s.runtime.presentUI=vi.fn();
  replies=[reply('ollama',[{name:'dabsteb-ui',arguments:{document:'{"version":1,"script":"bad"}'}}]),reply('ollama',[{name:'dabsteb-ui',arguments:{document:JSON.stringify({version:1,template:'finance',title:'Budget',income:65000,expenses:[{label:'Rent',amount:24000}]})}}]),reply('ollama',undefined,'Калькулятор создан')];
  const outcome=vi.fn();for await(const _ of streamToolAgent(s.params,{...s.options,presentationExpected:true,outcome})){}
  expect(s.runtime.presentUI).toHaveBeenCalledTimes(1);expect(outcome).toHaveBeenLastCalledWith('completed');expect(bodies[2].messages.at(-1).content).toContain('41000');
});
it('bounds an unresponsive provider by the task deadline and preserves a limit outcome',async()=>{
  const s=setup('openai');replies=[response=>{response.setHeader('Content-Type','text/event-stream');response.write(': connected\n\n');}];
  const run=async()=>{for await(const _ of streamToolAgent(s.params,{...s.options,maxDurationMs:1000})){};};
  await expect(run()).rejects.toThrow('лимит времени');expect(executeTool).not.toHaveBeenCalled();expect(bodies).toHaveLength(1);
},5000);
