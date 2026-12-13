import {mkdirSync,writeFileSync} from 'node:fs';
import {beforeEach,expect,it,vi} from 'vitest';
import {getProvider} from '../config/providers';
import {request} from './native';
import {loadCatalog} from './model-catalog';
import {discoverReasoning} from './reasoning';
import {streamChat,type StreamParams} from './providers/openai-compatible';
vi.mock('./native',()=>({request:vi.fn()}));
beforeEach(()=>vi.resetAllMocks());
it.skipIf(process.env.DABSTEB_MODELS_LIVE!=='1')('discovers live catalogs and sends exact Qwen reasoning choices to real Ollama without paid generation',async()=>{
 const recorded:{url:string;model:string;think:unknown;bytes:number}[]=[];
 vi.mocked(request).mockImplementation(async(url,options)=>{
   if(options?.method==='POST'&&String(url).endsWith('/api/chat')){const body=JSON.parse(String(options.body));recorded.push({url:String(url),model:body.model,think:body.think,bytes:String(options.body).length});}
   return fetch(url,options);
 });
 const controller=new AbortController(),local=getProvider('ollama'),cloud=getProvider('polza');
 const catalogs=await Promise.all([loadCatalog(local,'',undefined,controller.signal),loadCatalog(cloud,'',undefined,controller.signal)]);
 expect(catalogs[0].status).toBe('ready');expect(catalogs[0].models.length).toBeGreaterThan(0);expect(catalogs[1]).toMatchObject({status:'key-required',models:[]});
 const publicResponse=await request(cloud.modelsEndpoint!,{signal:controller.signal});expect(publicResponse.ok).toBe(true);expect((await publicResponse.json()).data.length).toBeGreaterThan(0);
 const model='qwen3.5:9b-q4_K_M',cap=await discoverReasoning(local,model,'',controller.signal);expect(cap).not.toBeNull();
 const runs=[];
 for(const choice of ['off','on']){
  expect(cap!.choices.some(c=>c.id===choice)).toBe(true);let answer='',thinking='';const started=Date.now();
  const options:StreamParams={endpoint:local.endpoint,providerId:local.id,protocol:local.protocol,model,messages:[{role:'user',content:'Ответь одним русским словом: привет.'}],reasoning:{capability:cap,choice},context:{window:8192,source:'manual'},maxOutputTokens:2048,signal:AbortSignal.timeout(90000)};
  for await(const chunk of streamChat(options)){if(chunk.type==='content')answer+=chunk.text;if(chunk.type==='reasoning')thinking+=chunk.text;}
  expect(answer.trim().length).toBeGreaterThan(0);runs.push({choice,answer,thinkingCharacters:thinking.length,elapsedMs:Date.now()-started});
 }
 expect(recorded.map(r=>r.think)).toEqual([false,true]);
 const polzaCap=await discoverReasoning(cloud,cloud.defaultModel,'',controller.signal);expect(polzaCap?.route).toBeTruthy();
 mkdirSync('artifacts/model-management-20261114-115735',{recursive:true});writeFileSync('artifacts/model-management-20261114-115735/live-api.json',JSON.stringify({checkedAt:new Date().toISOString(),catalogs:catalogs.map(c=>({id:c.id,status:c.status,count:c.models.length})),localRequests:recorded,runs,polza:{route:polzaCap?.route,choices:polzaCap?.choices},note:'Actual local inference. Polza public metadata only; no paid generation.'},null,2));
},210000);
