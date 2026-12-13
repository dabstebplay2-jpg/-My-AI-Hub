import {beforeEach,expect,it,vi} from 'vitest';
import {request} from '../native';
import {capabilitiesFromMetadata} from '../model-capabilities';
import {resetModelContextCache,resolveModelContext} from '../model-context';
import {synthesizeResearch} from './synthesis';
import {fallbackPlan} from './planner';
import type {ResearchReport} from './types';
import type {RequestContextDiagnostic} from '../providers/openai-compatible';
vi.mock('../native',()=>({request:vi.fn()}));
beforeEach(()=>{vi.resetAllMocks();resetModelContextCache();});
const text='Python поддерживает несколько подходов к программированию. Для установки интерпретатора доступны сборки для разных операционных систем. Программы выполняются интерпретатором Python.';
const report=():ResearchReport=>({id:'budget',mode:'smart',plan:fallbackPlan('Объясни подробно возможности Python по источникам'),sources:[{id:1,url:'https://www.python.org/about/',title:'Python programming language',snippet:text,score:1,quality:'primary',readStatus:'read',retrievedAt:'2026-11-15'}],documents:[{url:'https://www.python.org/about/',title:'Python programming language',text,headings:[],tables:[],pages:1,status:'read',retrievedAt:'2026-11-15'}],evidence:[{id:'e1',sourceId:1,url:'https://www.python.org/about/',text,kind:'excerpt',numbers:[]}],images:[],videos:[],gaps:[],conflicts:[],providers:[],steps:[],status:'complete',startedAt:'2026-11-15',finishedAt:'2026-11-15',requests:12,paidRequests:0});
it('sends a bounded tool-free Ollama request and receives substantive final content at 4096 tokens',async()=>{
 const params={endpoint:'http://localhost:11434/api/chat',model:'lfm2.5:24b',providerId:'ollama',protocol:'ollama' as const};let diagnostic:RequestContextDiagnostic|undefined;
 vi.mocked(request).mockResolvedValue(new Response(JSON.stringify({message:{content:'Python — язык программирования с поддержкой нескольких подходов. Программы выполняются интерпретатором; его сборки доступны для разных ОС. [1](https://www.python.org/about/)'},done:true})+'\n'));
 const result=await synthesizeResearch(report(),{...params,capabilities:capabilitiesFromMetadata(params,'ollama',{context_length:4096}),onRequest:d=>{diagnostic=d;}});
 expect(result.text).toContain('Программы выполняются интерпретатором');expect(result.status).toBe('completed');
 const [url,options]=vi.mocked(request).mock.calls[0];const body=JSON.parse(String(options?.body));expect(url).toBe(params.endpoint);expect(body.options.num_ctx).toBe(4096);expect(body.tools).toBeUndefined();expect(diagnostic!.estimatedInputTokens+diagnostic!.outputLimit+diagnostic!.safetyReserve!).toBeLessThanOrEqual(4096);expect(diagnostic!.breakdown!.toolSchemas).toBe(0);
});
it('changes context allocation only for an explicit per-model setting and caps it at the model maximum',async()=>{
 let allocation=4096;vi.mocked(request).mockImplementation(async(url,options)=>{
  if(String(url).endsWith('/api/show'))return Response.json({model_info:{'model.context_length':8192}});
  if(String(url).endsWith('/api/ps'))return Response.json({models:[{name:'selected',context_length:allocation}]});
  const body=JSON.parse(String(options?.body));allocation=body.options.num_ctx;return Response.json({done:true});
 });
 const params={endpoint:'http://localhost:11434/api/chat',model:'selected',prepare:true};
 expect((await resolveModelContext(params)).window).toBe(4096);expect(vi.mocked(request).mock.calls.some(([u])=>String(u).endsWith('/api/chat'))).toBe(false);
 expect((await resolveModelContext({...params,requestedContext:16384})).window).toBe(8192);
 const load=vi.mocked(request).mock.calls.find(([u])=>String(u).endsWith('/api/chat'))!;expect(JSON.parse(String(load[1]?.body))).toMatchObject({model:'selected',messages:[],options:{num_ctx:8192}});
});
