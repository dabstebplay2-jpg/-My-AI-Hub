import {beforeEach,describe,expect,it,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {parseFile} from './fileParser';
import {attachmentContext,makeDocument,readAttachment} from './documents';
import {chatCapabilities,chatToolDefinitions,executeChatTool,selectCapabilityGroups,type ChatToolRuntime} from './chat-tools';
import {DEFAULT_SETTINGS} from './types';
import {applyUIAction,evaluateUI,parseUIJSON,validateUIDocument} from './dynamic-ui';
import {resolveRequest} from './auto-route';
import {fallbackPlan,queryRelevant} from './research/planner';
import {rankSources} from './research/ranking';
import {systemTime} from './time-context';
import {createResearchRunner,mergeResearchReports} from './research/session';
import {restoreResearch} from './research/restore';
import type {ResearchReport} from './research/types';
import {newExecution,restoreExecution} from './execution';
import {calculate} from './calculator';
import {readPublicPage} from './research/reader';
import {EMPTY_STATE,newChat,parseWorkspace} from './workspace';

// The real PDF parser runs with the installed worker; only its browser URL is
// adapted to Node. No document text or PDF API is replaced with fixtures.
vi.mock('pdfjs-dist',async()=>{
  const actual=await vi.importActual<typeof import('pdfjs-dist')>('pdfjs-dist');
  return {...actual,GlobalWorkerOptions:{set workerSrc(_value:string){actual.GlobalWorkerOptions.workerSrc=pathToFileURL(createRequire(import.meta.url).resolve('pdfjs-dist/build/pdf.worker.min.mjs')).href;}}};
});
vi.mock('mammoth',async()=>{const actual=await vi.importActual<typeof import('mammoth')>('mammoth');return {default:{convertToHtml:({arrayBuffer}:{arrayBuffer:ArrayBuffer})=>actual.convertToHtml({buffer:Buffer.from(arrayBuffer)})}};});
const params={endpoint:'http://localhost:11434/api/chat',providerId:'ollama',protocol:'ollama' as const,model:'qwen3.5:9b-q4_K_M'};
const runtime=():ChatToolRuntime=>({settings:()=>structuredClone(DEFAULT_SETTINGS),directory:null,signal:new AbortController().signal,mode:'chat',regenerate:false,searchEnabled:true,command:vi.fn()});

describe('attached primary sources',()=>{
  it('restores stable document IDs, pages, tables and extraction errors after a workspace restart',()=>{
    const chat=newChat();chat.messages=[{role:'user',content:'Read these files'}];
    const document=makeDocument('source.pdf','pdf',[{kind:'paragraph',page:2,text:'Доход 92000 ₽'}],2);
    chat.attachments[0]=[{name:'source.pdf',type:'application/pdf',document,text:'Доход 92000 ₽'},{name:'scan.pdf',type:'application/pdf',error:'OCR недоступен'}];
    const restored=parseWorkspace(JSON.parse(JSON.stringify({...EMPTY_STATE,chats:{[chat.id]:chat},activeChatId:chat.id}))).chats[chat.id].attachments[0];
    expect(restored[0].document).toEqual(document);expect(restored[1].error).toBe('OCR недоступен');expect(readAttachment(restored,document.id)).toContain('"page":2');expect(attachmentContext(restored)).toContain('ОШИБКА ЧТЕНИЯ');
    const newer={name:'source.pdf',type:'application/pdf',text:'Обновлённый документ'};expect(readAttachment([...restored,newer],'source.pdf')).toContain('Обновлённый');expect(readAttachment([...restored,newer],document.id)).toContain('92000');
    const invalid=parseWorkspace({...EMPTY_STATE,chats:{[chat.id]:{...chat,attachments:{0:[{name:'future.pdf',document:{...document,version:99}}]}}}}).chats[chat.id].attachments[0];expect(invalid[0].error).toContain('восстановить');
  });
  it('extracts a real DOCX heading, Cyrillic paragraph and table',async()=>{
    const file=new File([readFileSync('src/core/fixtures/agent-document.docx')],'finances.docx');
    const parsed=await parseFile(file);
    expect(parsed.type,parsed.error).toBe('text');expect(parsed.content).toContain('65000 ₽');
    expect(parsed.document?.fragments.some(fragment=>fragment.kind==='heading')).toBe(true);
    expect(parsed.document?.fragments.find(fragment=>fragment.kind==='table')?.text).toContain('24000');
  });
  it('extracts both real PDF pages with stable source locations',async()=>{
    const parsed=await parseFile(new File([readFileSync('src/core/fixtures/agent-document.pdf')],'source.pdf'));
    expect(parsed.type,parsed.error).toBe('text');expect(parsed.document?.pages).toBe(2);
    expect(parsed.document?.fragments.map(fragment=>fragment.page)).toEqual([1,2]);
    expect(parsed.content).toContain('92000');expect(parsed.content).toContain('66500');
  });
  it('extracts actual XLSX Cyrillic rows using the maintained SheetJS release',async()=>{
    const XLSX=await import('xlsx');expect(XLSX.version).toBe('0.20.3');
    const workbook=XLSX.utils.book_new();XLSX.utils.book_append_sheet(workbook,XLSX.utils.aoa_to_sheet([['Категория','Сумма'],['Жильё',24000],['Подписки',4000]]),'Бюджет');
    const file=new File([XLSX.write(workbook,{type:'array',bookType:'xlsx'})],'расходы.xlsx');
    const parsed=await parseFile(file);expect(parsed.type,parsed.error).toBe('text');expect(parsed.content).toContain('Жильё,24000');expect(parsed.content).toContain('Лист: Бюджет');
    const publicDocument=await readPublicPage('https://example.org/расходы.xlsx',{fetcher:async url=>({url,mime:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',bytes:new Uint8Array(await file.arrayBuffer())})});
    expect(publicDocument.status).toBe('read');expect(publicDocument.text).toContain('Жильё,24000');
  });
  it('keeps failures explicit and shares initial context between documents',()=>{
    const files=[{name:'a',type:'text/plain',text:'A'.repeat(30000)},{name:'b',type:'text/plain',text:'B'.repeat(30000)},{name:'scan.pdf',type:'application/pdf',error:'Нет текстового слоя; OCR недоступен'}];
    const context=attachmentContext(files,6000);expect(context).toContain('AAAA');expect(context).toContain('BBBB');expect(context).toContain('ОШИБКА ЧТЕНИЯ');expect(context.length).toBeLessThan(7400);
    expect(readAttachment(files,'attachment_1',4,2)).toContain('"next":6');
    expect(()=>readAttachment(files,'scan.pdf')).toThrow('OCR');
  });
  it('limits oversized extraction honestly and rejects binary or unsupported files',async()=>{
    const document=makeDocument('large.txt','txt',[{kind:'paragraph',text:'Я'.repeat(510000)}]);
    expect(document.characters).toBe(500000);expect(document.warnings[0]).toContain('не прочитана');
    expect((await parseFile(new File([new Uint8Array([255,0,255])],'binary.txt'))).type).toBe('error');
    expect((await parseFile(new File(['zip'],'archive.zip'))).type).toBe('error');
  });
});
describe('search permission and execution catalog',()=>{
  it('blocks explicit network routes in off mode and does not force web for attachments in on mode',async()=>{
    expect(await resolveRequest('Найди в интернете последние новости ИИ','off',params)).toEqual({kind:'chat'});
    expect(await resolveRequest('Проанализируй документы','on',params,true)).toEqual({kind:'chat'});
    expect(await resolveRequest('Создай интерактивный финансовый калькулятор','on',params)).toEqual({kind:'chat'});
    expect(await resolveRequest('Новости ИИ','auto',params,false,[],true)).toMatchObject({kind:'tool',tool:'web_search'});
    expect(await resolveRequest('Проверь ещё раз','off',params,false,[{role:'user',content:'Genshin Impact 7.2'}])).toEqual({kind:'chat'});
  });
  it('cannot rediscover forbidden Internet tools or disabled mutations',async()=>{
    const env=runtime();env.webForbidden=true;env.groups=new Set(['discovery']);
    const found=await executeChatTool('discover_tools',{group:'web'},env);
    expect(found.ok).toBe(false);expect(JSON.parse(found.text)).toMatchObject({group:'web',tools:[],unavailable:expect.arrayContaining([expect.objectContaining({id:'web_search',code:'web_off'})])});expect(chatToolDefinitions(env).map(tool=>tool.function.name)).not.toContain('web_search');
    await expect(executeChatTool('read_webpage',{url:'https://example.org'},env)).rejects.toThrow('запрещён');
    expect(env.command).not.toHaveBeenCalled();
  });
  it('executes the advertised dabsteb-ui capability and rejects executable payloads',async()=>{
    const env=runtime();env.presentUI=vi.fn();env.groups=new Set(['interactive']);
    expect(chatCapabilities(env).find(tool=>tool.id==='dabsteb-ui')?.available()).toBe(true);
    const document={version:1,title:'Counter',state:{n:1},components:[{type:'input',bind:'n'}]};
    expect((await executeChatTool('dabsteb-ui',{document:JSON.stringify(document)},env)).ok).toBe(true);expect(env.presentUI).toHaveBeenCalledTimes(1);
    const rejected=await executeChatTool('dabsteb-ui',{document:JSON.stringify({...document,script:'fetch("file:///secret")'})},env);expect(rejected.ok).toBe(false);expect(rejected.text).toContain('script');
    expect(env.presentUI).toHaveBeenCalledTimes(1);expect(env.command).not.toHaveBeenCalled();
    expect(selectCapabilityGroups('Привет',false)).toEqual(new Set());
  });
  it('executes distinct refinements rather than returning the first cached search forever',async()=>{
    const execute=vi.fn().mockResolvedValue({ok:false,text:'No verified publications',sources:[]});
    const run=createResearchRunner({question:'Новости ИИ',history:[],mode:'smart',settings:()=>structuredClone(DEFAULT_SETTINGS),signal:new AbortController().signal,model:params,execute,directory:null,report:vi.fn()});
    await run(['AI news November 2026']);await run(['AI news November 2026']);await run(['AI official announcements November 2026']);
    expect(execute).toHaveBeenCalledTimes(2);expect(execute.mock.calls[1][1].queries).toEqual(['AI official announcements November 2026']);
  });
});
describe('news verification',()=>{
  beforeEach(()=>vi.useRealTimers());
  it('recognizes translated AI queries and rejects stale articles, homepages and undated read pages',()=>{
    const plan={...fallbackPlan('Найди последние новости ИИ',[],'smart',systemTime(new Date('2026-11-13T12:00:00+03:00'),'Europe/Moscow')),asOf:'2026-11-13',freshnessDays:14};
    expect(plan.kind).toBe('news');expect(queryRelevant('artificial intelligence announcements November 2026',plan.intent)).toBe(true);
    const rows=[{url:'https://example.org/',title:'AI news',publishedAt:'2026-11-12'},{url:'https://example.org/news',title:'AI news',publishedAt:'2026-11-12'},{url:'https://example.org/news/old',title:'AI model release',publishedAt:'2026-04-10'},{url:'https://example.org/news/unknown',title:'AI model release',readStatus:'read' as const},{url:'https://example.org/news/new-model',title:'AI model release',publishedAt:'2026-11-12',readStatus:'read' as const}];
    const sources=rankSources(rows,plan,10);expect(sources).toHaveLength(1);expect(sources[0].url).toContain('new-model');
  });
  it('keeps citation IDs stable across refinements and marks interrupted research as cancelled on restore',()=>{
    const source=(id:number,url:string)=>({id,url,title:'AI announcement',snippet:'AI release details',score:1,quality:'primary' as const,retrievedAt:'2026-11-13',readStatus:'read' as const});
    const base:ResearchReport={id:'research',mode:'smart',plan:fallbackPlan('Новости ИИ'),sources:[source(1,'https://example.org/old')],documents:[],evidence:[{id:'s1e1',sourceId:1,url:'https://example.org/old',text:'Original publication',kind:'excerpt',numbers:[]}],images:[],videos:[],gaps:[],conflicts:[],providers:[],steps:[],status:'partial',requests:2,paidRequests:0,startedAt:'2026-11-13'};
    const next:ResearchReport={...base,sources:[source(1,'https://example.org/new'),source(2,'https://example.org/old')],evidence:[{id:'s1e1',sourceId:1,url:'https://example.org/new',text:'New publication',kind:'excerpt',numbers:[]}],requests:3};
    const merged=mergeResearchReports(base,next);expect(merged.sources.find(item=>item.url.endsWith('/old'))?.id).toBe(1);expect(merged.sources.find(item=>item.url.endsWith('/new'))?.id).toBe(2);expect(merged.evidence.find(item=>item.text==='New publication')?.sourceId).toBe(2);expect(merged.requests).toBe(5);
    const restored=restoreResearch(merged)!;expect(restored.status).toBe('cancelled');expect(restored.finishedAt).toBeTruthy();expect(restored.gaps.join(' ')).toContain('перезапуском');
  });
});
describe('reactive plans and safe local applications',()=>{
  it('compiles a concise finance template into reactive catalog components with safe zero-income behavior',()=>{
    const doc=parseUIJSON(JSON.stringify({version:1,template:'finance',title:'Накопления',income:92000,expenses:[{label:'Расходы',amount:66500}],saved:18000,targets:[{label:'Компьютер',amount:120000},{label:'Резерв',amount:30000}]}));
    expect(evaluateUI(doc,{})).toMatchObject({balance:25500,needed:132000,months:6});
    expect(evaluateUI(doc,{expense0:72000})).toMatchObject({balance:20000,months:7});
    expect(evaluateUI(doc,{income:66500})).toMatchObject({balance:0,months:0});
    expect(evaluateUI(doc,{income:100})).toMatchObject({balance:-66400,months:0});
    expect(evaluateUI(doc,{income:66500.5})).toMatchObject({balance:0.5,months:264000});
    expect(doc.components.some(node=>node.type==='chart')).toBe(true);
    expect(()=>parseUIJSON(JSON.stringify({version:1,template:'finance',title:'Bad',income:1,expenses:[],script:'fetch(1)'}))).toThrow('script');
  });
  it('computes a multi-category budget from the same finance template',()=>{
    const doc=parseUIJSON(JSON.stringify({version:1,template:'finance',title:'Бюджет',income:65000,expenses:[{label:'Жильё',amount:24000},{label:'Продукты',amount:12000},{label:'Транспорт',amount:5000},{label:'Подписки',amount:4000}]}));
    expect(evaluateUI(doc,{}).balance).toBe(20000);expect(evaluateUI(doc,{expense0:30000}).balance).toBe(14000);
  });
  it('computes the 6-month plan and updates all scenario references',()=>{
    const doc=validateUIDocument({version:1,title:'План',state:{income:92000,expenses:66500,saved:18000,computer:120000,reserve:30000},computed:{monthly:'income-expenses',target:'computer+reserve',needed:'max(0,target-saved)',months:'ceil(needed/monthly)'},components:[]});
    expect(evaluateUI(doc,{})).toMatchObject({monthly:25500,needed:132000,months:6});
    expect(evaluateUI(doc,{expenses:72000})).toMatchObject({monthly:20000,months:7});
    expect(evaluateUI(doc,{saved:150000}).months).toBe(0);
  });
  it('updates seven independent kingdoms atomically, survives serialization and resets',()=>{
    const state:Record<string,number>={turn:0};const expressions:Record<string,string>={turn:'turn+1'};
    for(let i=1;i<=7;i++){state['food'+i]=i*10;expressions['food'+i]=`food${i}+${i}`;}
    const doc=validateUIDocument({version:1,title:'Королевства',state,computed:{total:Array.from({length:7},(_,i)=>'food'+(i+1)).join('+')},components:[{type:'button',label:'Ход',action:{type:'update',expressions}}]});
    const moved=applyUIAction(doc,{},doc.components[0].action!);expect(moved).toMatchObject({turn:1,food1:11,food7:77});
    const restored=JSON.parse(JSON.stringify({doc,values:moved}));expect(evaluateUI(restored.doc,restored.values).total).toBe(308);
    expect(applyUIAction(doc,moved,{type:'reset'}).food7).toBe(70);
  });
  it('compiles seven kingdom controls into an atomic turn, including starvation and changed policy',()=>{
    const doc=parseUIJSON(JSON.stringify({version:1,template:'kingdoms',title:'Учебный мир',kingdoms:Array.from({length:7},(_,index)=>({name:'Королевство '+(index+1),food:1000,gold:500,population:100,production:120}))}));
    const turn=doc.components.find(node=>node.action?.type==='update')!.action!;
    const after=applyUIAction(doc,{},turn);expect(after).toMatchObject({turn:1,food0:1020,gold0:505,population0:101,food6:1020});
    const hungry=applyUIAction(doc,{food0:0,production0:0,taxRate:0.2},turn);expect(hungry).toMatchObject({food0:0,population0:95,gold0:520,food6:1020});
    expect(evaluateUI(JSON.parse(JSON.stringify(doc)),after)).toMatchObject({turn:1,food6:1020});
    expect(applyUIAction(doc,after,{type:'reset'}).turn).toBe(0);
  });
  it('rejects arbitrary actions and unsafe expressions before rendering',()=>{
    expect(()=>validateUIDocument({version:1,title:'Bad',state:{n:1},components:[{type:'button',action:{type:'update',expressions:{n:'fetch(1)'}}}]})).toThrow();
    expect(()=>calculate('Math.ceil(10)')).toThrow();expect(calculate('ceil(132000/25500)')).toBe(6);expect(calculate('min(4,2)')).toBe(2);
  });
  it('restores task identity and committed receipts, rejecting malformed operation records',()=>{
    const run={...newExecution(),task:{id:'task1',request:'Create and read a file',provider:'ollama',model:'qwen',capabilities:['create_file']},committed:[{key:'a'.repeat(64),tool:'create_file' as const,result:{ok:true as const,text:'Native verified receipt'},timestamp:Date.now()}]};
    const restored=restoreExecution(JSON.parse(JSON.stringify(run)))!;expect(restored.status).toBe('stopped');expect(restored.task?.id).toBe('task1');expect(restored.committed).toHaveLength(1);
    expect(restoreExecution({...run,committed:[{key:'untrusted',tool:'shell'}]})?.committed).toEqual([]);
  });
});
