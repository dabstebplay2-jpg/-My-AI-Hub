import {beforeEach,expect,it,vi} from 'vitest';
import {fallbackPlan,queryRelevant} from './planner';
import {rankSources} from './ranking';
import {groundedComparisonAnswer,comparisonCells} from './comparison';
import {faithfulTranslation} from './translation';
import {streamChat} from '../providers/openai-compatible';
import type {ResearchReport} from './types';
vi.mock('../providers/openai-compatible',async original=>({...await original<object>(),streamChat:vi.fn()}));
beforeEach(()=>vi.resetAllMocks());
function fixture():ResearchReport{
  const plan=fallbackPlan('Сравни Ollama, llama.cpp и LM Studio по функциональности');
  const sources=rankSources([{url:'https://docs.ollama.com/api',title:'Ollama API',snippet:'Ollama API server',readStatus:'read'},{url:'https://github.com/ggml-org/llama.cpp',title:'llama.cpp server',snippet:'llama.cpp CLI GPU GGUF API',readStatus:'read'},{url:'https://lmstudio.ai/docs',title:'LM Studio documentation',snippet:'LM Studio desktop API GPU',readStatus:'read'}],plan,12);
  return {id:'1',mode:'smart',plan,sources,documents:[],evidence:sources.map(source=>({id:'fact'+source.id,sourceId:source.id,url:source.url,kind:'excerpt',text:source.title+' supports an API server and provides documented local GPU inference features. Use the desktop interface or command line documented by the project.',numbers:[]})),images:[],videos:[],providers:[],steps:[],gaps:[],conflicts:[],status:'partial',requests:1,paidRequests:0,startedAt:'2026-11-03'};
}
it('reads a balanced first page per comparison entity instead of spending all slots on Ollama',()=>{
  const report=fixture();const many=Array.from({length:20},(_,i)=>({url:'https://docs.ollama.com/page'+i,title:'Ollama API GPU documentation '+i,snippet:'Ollama features'}));
  const ranked=rankSources([...many,...report.sources],report.plan,12);expect(ranked.slice(0,3).some(source=>source.url.includes('lmstudio.ai'))).toBe(true);expect(ranked.slice(0,3).some(source=>source.url.includes('ggml-org/llama.cpp'))).toBe(true);
});
it('keeps comparison fields and citations fixed and rejects invented numbers or programming languages',async()=>{
  vi.mocked(streamChat).mockImplementation(async function*(){yield {type:'content',text:JSON.stringify({cells:[{id:'e0f0',translation:'В 2099 году система стала быстрее в 90 раз'},{id:'e2f0',translation:'LM Studio написана на Java и требует Rust'},{id:'fake',translation:'Новая неподтверждённая система'}]})};});
  const report=fixture();const answer=await groundedComparisonAnswer(report,{endpoint:'http://fixture',model:'fixture'});expect(answer).not.toContain('2099');expect(answer).not.toContain('написана на Java');expect(answer).not.toContain('Новая неподтверждённая');expect(answer).toContain('не ранжировались');expect(answer).toContain('lmstudio.ai/docs');expect(comparisonCells(report)).toHaveLength(9);
});
it('does not treat an absent fragment as evidence that an application lacks an API',async()=>{
  const report=fixture();report.evidence=report.evidence.filter(fact=>!fact.url.includes('lmstudio.ai'));const answer=await groundedComparisonAnswer(report);expect(answer).toContain('Не установлено по прочитанным материалам');expect(answer).not.toContain('не подходит для интеграции API');
});
it('rejects an obsolete year invented by the query planner',()=>{expect(fallbackPlan('Сравни Ollama, llama.cpp и LM Studio').queries.join(' ')).not.toContain('2024');expect(queryRelevant('Ollama features API 2024','Сравни Ollama, llama.cpp и LM Studio')).toBe(false);});
it('validates literal translation without claiming semantic truth from a number check',()=>{expect(faithfulTranslation('API server uses GPU','Сервер API использует GPU',200)).toBe(true);expect(faithfulTranslation('API server','API требует Java и Rust',200)).toBe(false);});
it('omits MDX cards and repository chrome while retaining actual document prose',async()=>{
  const report=fixture();const source=report.sources.find(source=>source.url.includes('lmstudio.ai'))!;
  report.evidence=report.evidence.filter(fact=>fact.sourceId!==source.id);
  report.documents=[{url:source.url,title:source.title,text:'<Card title="Developer" description="Local REST API" icon="<Code />" />\nSystem requirements [#system-requirements]\nserver.log contains the most recent server logs\nLM Studio can serve local models on OpenAI-compatible endpoints.\nLM Studio supports running GGUF models with GPU acceleration.\nRepository navigation Last commit convert_hf_to_gguf.py convert_model.py',status:'read',retrievedAt:'2026-11-03',pages:1,tables:[],headings:[]}];
  const answer=await groundedComparisonAnswer(report);expect(answer).toContain('serve local models on OpenAI-compatible endpoints');expect(answer).toContain('supports running GGUF models');expect(answer).not.toContain('server.log');expect(answer).not.toContain('‹Card');expect(answer).not.toContain('convert_hf_to');
});
