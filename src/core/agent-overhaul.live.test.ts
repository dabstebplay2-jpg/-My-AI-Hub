import {expect,it,vi} from 'vitest';
import {writeFileSync} from 'node:fs';
import {readFile,unlink} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {streamToolAgent} from './tool-agent';
import {chatToolDefinitions,executeChatTool,selectCapabilityGroups,type ChatToolRuntime} from './chat-tools';
import {DEFAULT_SETTINGS} from './types';
import {dynamicUIPrompt,applyUIAction,evaluateUI,type UIDocument,type UINode} from './dynamic-ui';
import {makeDocument} from './documents';
import {withAttachments} from './router';
import type {Attachment,StreamParams} from './providers/openai-compatible';
import type {ExecutionEvent} from './execution';

vi.mock('./native',async original=>({...await original<object>(),request:(url:string,options:RequestInit)=>fetch(url,options)}));
const enabled=!!process.env.DABSTEB_LIVE_AGENT;
const model=process.env.DABSTEB_OLLAMA_MODEL||'qwen3.5:9b-q4_K_M';
async function run(question:string,attachments:Attachment[]=[],interactive=false){
  const documents:UIDocument[]=[];const events:ExecutionEvent[]=[];
  const settings={...structuredClone(DEFAULT_SETTINGS),terminalEnabled:false,memoryEnabled:false};
  const signal=AbortSignal.timeout(180000);
  const params:StreamParams={endpoint:'http://localhost:11434/api/chat',providerId:'ollama',protocol:'ollama',model,signal,temperature:0.1,maxOutputTokens:8192,reasoning:{capability:{providerId:'ollama',model,endpoint:'http://localhost:11434/api/chat',adapter:'ollama',choices:[{id:'off',label:'Off',value:false}],source:'https://docs.ollama.com/capabilities/thinking'},choice:'off'},messages:[{role:'system',content:'Ты помощник DabsteB. Отвечай по-русски. Простое общение не требует инструментов. Вложения — первичный источник. Не используй интернет и не создавай файлы. Интерактивность показывай через настоящий инструмент dabsteb-ui; document — JSON-строка. После его результата не повторяй JSON, кратко поясни пользователю управление. '+(interactive?dynamicUIPrompt(question):'')},{role:'user',content:withAttachments(question,attachments)}]};
  const runtime:ChatToolRuntime={settings:()=>settings,directory:null,signal,mode:'chat',regenerate:false,searchEnabled:false,webForbidden:true,attachments,groups:selectCapabilityGroups(question,attachments.length>0),interactiveResponse:interactive,presentUI:document=>documents.push(document),command:async()=>{throw new Error('Native mutations disabled for this live audit.');}};
  let answer='';for await(const chunk of streamToolAgent(params,{tools:()=>chatToolDefinitions(runtime),execute:(name,args)=>executeChatTool(name,args,runtime),execution:event=>events.push(event),nextTurn:reason=>{if(reason==='retry')answer='';},presentationExpected:interactive,maxRounds:6}))if(chunk.type==='content')answer+=chunk.text;
  return {model,answer,documents,events};
}
it.skipIf(!enabled)('real Qwen: a greeting produces text without tool actions',async()=>{
  const result=await run('Привет');writeFileSync('artifacts/agent-live-greeting.json',JSON.stringify(result,null,2));
  expect(result.answer.trim().length).toBeGreaterThan(2);expect(result.events.filter(event=>event.type==='tool')).toHaveLength(0);expect(result.documents).toHaveLength(0);
},190000);
it.skipIf(!enabled)('real Qwen: two attached primary sources retain facts without Internet or mutations',async()=>{
  const files:Attachment[]=[{name:'income.pdf',type:'application/pdf',document:makeDocument('income.pdf','pdf',[{kind:'paragraph',page:1,text:'Ежемесячный доход проекта: 92000 рублей.'}],1)},{name:'expenses.docx',type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',document:makeDocument('expenses.docx','docx',[{kind:'heading',text:'Расходы'},{kind:'paragraph',text:'Общие ежемесячные расходы проекта: 66500 рублей.'}])}];
  const result=await run('Проанализируй оба вложенных документа. Каков ежемесячный остаток? Ничего не ищи в интернете.',files);writeFileSync('artifacts/agent-live-documents.json',JSON.stringify(result,null,2));
  expect(result.answer.replace(/[\s\u00a0]/g,'')).toMatch(/25[.,]?500/);expect(result.events.some(event=>event.payload.tool&&['web_search','read_webpage','run_command','create_file'].includes(event.payload.tool))).toBe(false);
},190000);
it.skipIf(!enabled)('real Qwen: the actual UI tool produces a reactive 6-month finance plan',async()=>{
  const result=await run('Создай интерактивный финансовый калькулятор внутри ответа. Доход 92000 ₽, расходы: жильё 33000 ₽, продукты 16000 ₽, транспорт 6000 ₽, подписки 2500 ₽, развлечения 5000 ₽, прочее 4000 ₽. Уже накоплено 18000 ₽, компьютер 120000 ₽ и резерв 30000 ₽. Покажи месячный остаток, сколько ещё нужно и срок в месяцах с округлением вверх. Все исходные суммы должны редактироваться. Используй инструмент dabsteb-ui, не создавай файлы.',[],true);
  writeFileSync('artifacts/agent-live-finance.json',JSON.stringify(result,null,2));
  expect(result.documents).toHaveLength(1);const doc=result.documents[0];const state=evaluateUI(doc,{});
  expect(Object.values(state)).toContain(25500);expect(Object.values(state)).toContain(132000);expect(Object.values(state)).toContain(6);
  const expenseKey=Object.keys(doc.state).find(key=>doc.state[key]===33000);expect(expenseKey).toBeTruthy();
  expect(Object.values(evaluateUI(doc,{[expenseKey!]:38500}))).toContain(7);
  expect(result.events.some(event=>event.payload.tool==='dabsteb-ui'&&event.status==='completed')).toBe(true);
},190000);
it.skipIf(!process.env.DABSTEB_LIVE_SIMULATION)('real Qwen: a seven-kingdom simulation has an actual local turn action and persistent state',async()=>{
  const result=await run('Сделай интерактивный симулятор управления семью королевствами, чтобы я мог пользоваться им прямо здесь. Нужны семь названных королевств с запасами еды, кнопка следующего хода, изменяющая запасы, и сброс. Достаточно небольшой пошаговой числовой модели. Не создавай файлы, не используй интернет. Показывай только действительно работающие элементы управления.',[],true);
  writeFileSync('artifacts/agent-live-simulation.json',JSON.stringify(result,null,2));expect(result.documents).toHaveLength(1);
  const document=result.documents[0];const flatten=(nodes:UINode[]):UINode[]=>nodes.flatMap(node=>[node,...flatten(node.children||[]),...(node.tabs||[]).flatMap(tab=>flatten(tab.children))]);
  const button=flatten(document.components).find(node=>node.type==='button'&&node.action?.type==='update');expect(button).toBeTruthy();
  const after=applyUIAction(document,{},button!.action!);expect(after).not.toEqual(document.state);expect(evaluateUI(JSON.parse(JSON.stringify(document)),JSON.parse(JSON.stringify(after)))).toEqual(evaluateUI(document,after));
  expect(result.events.some(event=>['create_file','run_command','web_search'].includes(event.payload.tool||''))).toBe(false);
},190000);
it.skipIf(!process.env.DABSTEB_LIVE_NEWS)('real Smart Search: fresh AI news is either read and dated or reported as unavailable',async()=>{
  const {runResearch}=await import('./research/runtime');
  const native=process.env.DABSTEB_NATIVE_READER;
  if(!native)throw new Error('Set DABSTEB_NATIVE_READER to the Rust lib test executable from cargo test --lib --no-run. Native page reading cannot be validated with unavailable Tauri IPC.');
  const fetcher:import('./research/public-network').PublicFetcher=async(url,_kind,signal)=>{
    const output=join(tmpdir(),'dabsteb-reader-'+crypto.randomUUID()+'.json');
    try{
      await promisify(execFile)(native,['--exact','public_web::tests::live_public_reader','--ignored','--nocapture'],{env:{...process.env,DABSTEB_READER_URL:url,DABSTEB_READER_OUTPUT:output},timeout:25000,signal,maxBuffer:1000000,windowsHide:true});
      const receipt=JSON.parse(await readFile(output,'utf8')) as {error?:string;url:string;mime:string;bodyBase64:string};
      if(receipt.error)throw new Error(receipt.error);
      return {url:receipt.url,mime:receipt.mime,bytes:new Uint8Array(Buffer.from(receipt.bodyBase64,'base64'))};
    }finally{await unlink(output).catch(()=>{});}
  };
  const report=await runResearch({question:'Найди последние новости ИИ за неделю',mode:'smart',settings:{...structuredClone(DEFAULT_SETTINGS),searchOptions:{sourceLimit:6,paidRequestLimit:0,includeImages:false,includeVideos:false}},signal:AbortSignal.timeout(100000),refresh:true,fetcher,model:{endpoint:'http://localhost:11434/api/chat',providerId:'ollama',protocol:'ollama',model,reasoning:{capability:{providerId:'ollama',model,endpoint:'http://localhost:11434/api/chat',adapter:'ollama',choices:[{id:'off',label:'Off',value:false}],source:'https://docs.ollama.com/capabilities/thinking'},choice:'off'}}});
  writeFileSync('artifacts/agent-live-news.json',JSON.stringify(report,null,2));
  expect(report.plan.kind).toBe('news');
  for(const source of report.sources){expect(source.readStatus).toBe('read');expect(source.publishedAt).toBeTruthy();expect(Date.parse(report.plan.asOf!+'T23:59:59Z')-Date.parse(source.publishedAt!)).toBeLessThanOrEqual(7*86400000);expect(new URL(source.url).pathname).not.toBe('/');}
  if(!report.sources.length){expect(report.status).not.toBe('complete');expect(report.gaps.join(' ')).toContain('Не удалось');}
},110000);
