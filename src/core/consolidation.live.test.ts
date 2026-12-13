import {describe,expect,it} from 'vitest';
import {chatToolDefinitions,executeChatTool,type ChatToolRuntime} from './chat-tools';
import {capabilitiesFromMetadata} from './model-capabilities';
import {streamChat,type StreamParams} from './providers/openai-compatible';
import {streamToolAgent} from './tool-agent';
import {DEFAULT_SETTINGS} from './types';
import type {ExecutionEvent} from './execution';

const lane=process.env.DABSTEB_CONSOLIDATION_LIVE;
const polza=lane==='polza';
const prism=lane==='prism';
const endpoint=polza?'https://polza.ai/api/v1/chat/completions':`http://127.0.0.1:${prism?18948:18947}/v1/chat/completions`;
const name=polza?'upstage/solar-mini4':prism?'bonsai-test':'inkling-test';
const apiKey=polza?process.env.POLZA_API_KEY:undefined;
const invokeOptions={endpoint,apiKey,model:name,providerId:polza?'polza':'consolidation-local',protocol:'openai' as const,
  providerAdapter:polza?'polza' as const:'llamacpp' as const};
const window=prism?4096:8192;
const capabilities=capabilitiesFromMetadata(invokeOptions,polza?'compatible':'llamacpp',{context_length:window,...(!polza?{n_ctx:window}:{}),supported_parameters:['tools']});
const makeParams=(user:string,maxOutputTokens=256):StreamParams=>({...invokeOptions,capabilities,maxOutputTokens,temperature:0,
  signal:AbortSignal.timeout(110000),messages:[{role:'system',content:'Follow the user instructions and use the registered tools for actions.'},{role:'user',content:user}]});

describe.runIf(lane==='local'||prism||polza)('existing model over the production adapter',()=>{
  it('streams a finished ordinary answer with a token budget',async()=>{
    if(polza)expect(Boolean(apiKey)).toBe(true);
    let text='';
    for await(const part of streamChat(makeParams('Reply with the single word SUN.')))if(part.type==='content')text+=part.text;
    expect(text.trim()).toMatch(/^SUN[.!]?$/i);
  },120000);

  it('executes a real calculated tool result, returns it to the model, and continues',async()=>{
    const params=makeParams('Call calculate with expression "41*37". Use the tool result to reply accurately. Do not calculate without the tool.');
    const events:ExecutionEvent[]=[];
    const runtime:ChatToolRuntime={settings:()=>DEFAULT_SETTINGS,directory:null,signal:params.signal!,mode:'chat',regenerate:false,
      searchEnabled:false,groups:new Set(['compute']),command:async()=>{throw new Error('Only the calculator is enabled');}};
    let text='';
    for await(const part of streamToolAgent(params,{
      tools:()=>chatToolDefinitions(runtime),execute:(tool,args)=>executeChatTool(tool,args,runtime),
      execution:event=>events.push(event),maxRounds:3,
    }))if(part.type==='content')text+=part.text;
    expect(events.some(event=>event.payload.tool==='calculate'&&event.status==='completed'&&event.payload.result?.includes('1517'))).toBe(true);
    expect(text).toContain('1517');
  },120000);

  it('gets real SearXNG sources and gives their URLs to the model',async()=>{
    const params=makeParams('Use web_search with one query: "Python pathlib documentation". After the call, report one documentation URL from the result.');
    const events:ExecutionEvent[]=[];
    const runtime:ChatToolRuntime={settings:()=>({...DEFAULT_SETTINGS,searchProvider:'searxng',apiKeys:{searxng:'http://127.0.0.1:8080'}}),
      directory:null,signal:params.signal!,mode:'chat',regenerate:false,searchEnabled:true,groups:new Set(['web']),
      command:async()=>{throw new Error('Only Web Search is enabled');}};
    let text='';
    for await(const part of streamToolAgent(params,{
      tools:()=>chatToolDefinitions(runtime).filter(tool=>tool.function.name==='web_search'),
      execute:(tool,args)=>executeChatTool(tool,args,runtime),execution:event=>events.push(event),maxRounds:3,
    }))if(part.type==='content')text+=part.text;
    const result=events.find(event=>event.payload.tool==='web_search'&&event.status==='completed')?.payload.result;
    expect(result).toContain('docs.python.org');
    expect(text).toContain('docs.python.org');
  },120000);

  it('cancels the stream after observing the first real chunk',async()=>{
    const controller=new AbortController();
    const params={...makeParams('Name five common colors with one example for each.'),signal:controller.signal};
    let received=false;
    await expect(async()=>{
      for await(const part of streamChat(params)){
        if(part.text&&!received){received=true;controller.abort(new DOMException('Consolidation probe cancelled','AbortError'));}
      }
    }).rejects.toMatchObject({name:'AbortError'});
    expect(received).toBe(true);
  },120000);
});
