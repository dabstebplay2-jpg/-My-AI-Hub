import {writeFileSync} from 'node:fs';
import {expect,it,vi} from 'vitest';
import {streamChat} from './providers/openai-compatible';
import {request} from './native';
import {assembleResponse,responseStructurePrompt} from './response-document';
import {discoverReasoning} from './reasoning';
import {getProvider} from '../config/providers';
vi.mock('./native',()=>({request:vi.fn()}));
it.skipIf(process.env.DABSTEB_RESPONSE_LIVE!=='1')('streams actual Qwen and LFM responses and validates their structured data',async()=>{
 vi.mocked(request).mockImplementation((url,options)=>fetch(url,options));
 const results=[];
 for(const model of ['qwen3.5:9b-q4_K_M','lfm2.5:24b'])for(const question of ['Привет! Ответь кратко по-русски.','Построй столбчатую диаграмму по моим данным: январь — 9000 рублей, февраль — 12000 рублей. Перед графиком и после него дай короткое пояснение.']){
  const start=Date.now();let firstTextMs:number|undefined,answer='';let usage:unknown;
  const cap=await discoverReasoning(getProvider('ollama'),model,'',new AbortController().signal);const choice=cap?.choices.some(c=>c.id==='off')?'off':'auto';
  for await(const chunk of streamChat({endpoint:'http://localhost:11434/v1/chat/completions',providerId:'ollama',protocol:'ollama',model,reasoning:{capability:cap,choice},messages:[{role:'system',content:'Отвечай по-русски. Сохраняй данные пользователя. '+responseStructurePrompt(question)},{role:'user',content:question}],maxOutputTokens:2048,context:{window:8192,source:'manual'},onUsage:u=>usage=u,signal:AbortSignal.timeout(120000)}))if(chunk.type==='content'){firstTextMs??=Date.now()-start;answer+=chunk.text;}
  const document=assembleResponse(answer);const chart=document.blocks.find(b=>b.type==='chart');
  const valid=question.startsWith('Привет')?answer.trim().length>0:chart?.type==='chart'&&JSON.stringify(chart.points.map(p=>p.value))==='[9000,12000]';
  results.push({model,choice,question,answer,document,valid,firstTextMs,elapsedMs:Date.now()-start,usage});
  writeFileSync('artifacts/response-engine-20261114/live-results.json',JSON.stringify(results,null,2));expect(valid).toBe(true);
 }
},500000);
