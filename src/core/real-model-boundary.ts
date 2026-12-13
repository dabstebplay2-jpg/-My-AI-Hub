import {Channel,invoke,isTauri} from '@tauri-apps/api/core';
import {capabilitiesFromMetadata} from './model-capabilities';
import type {StreamParams} from './providers/openai-compatible';
import {errorMessage} from './types';

export interface IsolatedFileTools {
  list(path:string):Promise<string[]>;
  read(path:string):Promise<string>;
  create?: (path:string,content:string)=>Promise<number>;
}

interface ScopeInfo {endpoint:string; model:string; prompt:string; create:boolean}
type Frame = {kind:'head';status:number;content_type:string|null} |
  {kind:'chunk';bytes:number[]} | {kind:'end'};

async function requestIsolatedModel(url:string|URL,options:RequestInit={}):Promise<Response>{
  const {signal}=options;
  signal?.throwIfAborted();
  const headers=new Headers(options.headers);
  if ([...headers].some(([name,value])=>name!=='content-type'||value!=='application/json')
      || (options.body!=null&&typeof options.body!=='string')) {
    throw new Error('Isolated model transport only accepts unauthenticated JSON');
  }
  const id=crypto.randomUUID();
  await invoke('real_model_http_reserve',{id});
  const cancellation=()=>invoke('real_model_http_cancel',{id}).catch(()=>{});
  if(signal?.aborted){await cancellation();signal.throwIfAborted();}

  return new Promise<Response>((resolve,reject)=>{
    const frames=new Channel<Frame>();
    let pipe:ReadableStreamDefaultController<Uint8Array>;
    let opened=false, ended=false, released=false, settled=false;
    let finish:Promise<void>;
    const body=new ReadableStream<Uint8Array>({
      start(controller){pipe=controller;},
      async cancel(){settled=true;await cancellation();await finish.catch(()=>{});},
    });
    const fail=(error:unknown)=>{
      if(settled)return;
      settled=true;
      const reason=error instanceof Error?error:new Error(errorMessage(error));
      if(opened)pipe.error(reason);
      else reject(reason);
    };
    const abort=()=>{fail(signal?.reason);void cancellation();};
    const close=()=>{
      if(ended&&released&&!settled){settled=true;pipe.close();}
    };
    frames.onmessage=frame=>{
      if(settled)return;
      try{
        if(frame.kind==='head'){
          const response=new Response([204,205].includes(frame.status)?null:body,{
            status:frame.status,headers:frame.content_type?{'Content-Type':frame.content_type}:{},
          });
          opened=true;
          resolve(response);
        }else if(frame.kind==='chunk'){
          pipe.enqueue(Uint8Array.from(frame.bytes));
        }else{
          ended=true;close();
        }
      }catch(error){fail(error);void cancellation();}
    };
    signal?.addEventListener('abort',abort,{once:true});
    finish=invoke<void>('real_model_http_send',{
      id,url:String(url),method:options.method??'GET',body:options.body??null,frames,
    }).then(()=>{
      released=true;close();
    },fail).finally(()=>signal?.removeEventListener('abort',abort));
  });
}

export class RealModelBoundary {
  private constructor(
    readonly model: Omit<StreamParams,'messages'> & Required<Pick<StreamParams,'capabilities'|'transport'>>,
    readonly files: IsolatedFileTools,
    private readonly fixturePrompt:string,
  ){}

  acceptsPrompt(text:string):boolean{return text===this.fixturePrompt;}

  // There is no way to provision a native scope from a WebView. A trusted
  // isolated host must provision it before this read-only preflight.
  static async connect(signal?:AbortSignal):Promise<RealModelBoundary>{
    signal?.throwIfAborted();
    if(!isTauri())throw new Error('BLOCKED: isolated native host is unavailable');
    let info:ScopeInfo;
    try {info=await invoke<ScopeInfo>('real_model_scope_info');}
    catch(error){throw new Error(errorMessage(error));}
    const endpoint=new URL(info.endpoint);
    const ollama=endpoint.pathname==='/api/chat';
    const listed=await requestIsolatedModel(new URL(ollama?'/api/tags':'/v1/models',endpoint),{signal});
    if(!listed.ok)throw new Error('BLOCKED: local model catalog HTTP '+listed.status);
    const catalog=await listed.json();
    const rows=ollama?catalog?.models:catalog?.data;
    const entry=Array.isArray(rows)?rows.find(row=>(ollama?row?.name??row?.model:row?.id)===info.model):undefined;
    if(!entry){
      throw new Error('BLOCKED: configured model ID is absent from the local catalog');
    }
    let metadata:Record<string,unknown>=ollama?{}:{loaded_context_length:entry.loaded_context_length};
    if(ollama){
      const response=await requestIsolatedModel(new URL('/api/show',endpoint),{
        method:'POST',body:JSON.stringify({model:info.model}),signal,
      });
      if(!response.ok)throw new Error('BLOCKED: local model metadata HTTP '+response.status);
      const value=await response.json();
      if(!Array.isArray(value?.capabilities)||!value.capabilities.includes('tools')){
        throw new Error('BLOCKED: local model did not report native tool support');
      }
      metadata={supports_tools:true};
    }
    const params={
      endpoint:endpoint.href,model:info.model,providerId:'isolated-local',
      protocol:ollama?'ollama' as const:'openai' as const,transport:requestIsolatedModel,
      maxOutputTokens:1024,
    };
    return new RealModelBoundary(
      {...params,capabilities:capabilitiesFromMetadata(params,ollama?'ollama':'compatible',metadata)},
      {
        list:path=>invoke<string[]>('real_model_list',{path}),
        read:path=>invoke<string>('real_model_read',{path}),
        ...(info.create?{create:(path:string,content:string)=>invoke<number>('real_model_create',{path,content})}:{}),
      },
      info.prompt,
    );
  }
}
