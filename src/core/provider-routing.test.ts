import {beforeEach,expect,it,vi} from 'vitest';
import {PROVIDERS} from '../config/providers';
import {modelRef,modelRequest,requireModelConnection} from './model-catalog';
import {request} from './native';
import {streamChat} from './providers/openai-compatible';
vi.mock('./native',()=>({request:vi.fn()}));
beforeEach(()=>vi.resetAllMocks());
it.each(['anthropic/claude-same','openai/gpt-same','Claude Opus:ExactCase'])('sends Polza model %s only to Polza with its original ID and key',async modelId=>{
 const params=modelRequest(modelRef('polza',modelId),PROVIDERS,{polza:'polza-fixture',openai:'openai-fixture',anthropic:'anthropic-fixture'});
 vi.mocked(request).mockResolvedValue(new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'));
 const content=[];
 for await(const chunk of streamChat({...params,messages:[{role:'user',content:'Hello'}],context:{window:8192,source:'manual'}}))content.push(chunk.text);
 expect(content.join('')).toBe('ok');expect(request).toHaveBeenCalledTimes(1);
 const [url,options]=vi.mocked(request).mock.calls[0];
 expect(url).toBe('https://polza.ai/api/v1/chat/completions');expect(options?.headers).toHaveProperty('Authorization','Bearer polza-fixture');expect(options?.headers).not.toHaveProperty('x-api-key');expect(JSON.parse(String(options?.body)).model).toBe(modelId);
});
it('routes identical IDs independently through each selected service and does not borrow another service key',()=>{
 const keys={polza:'polza-key',openai:'openai-key',anthropic:'anthropic-key'};
 const variants=['polza','openai','anthropic'].map(id=>modelRequest(modelRef(id,'same-id'),PROVIDERS,keys));
 expect(new Set(variants.map(v=>v.endpoint)).size).toBe(3);expect(variants.map(v=>v.apiKey)).toEqual(['polza-key','openai-key','anthropic-key']);expect(variants.every(v=>v.model==='same-id')).toBe(true);
 expect(()=>requireModelConnection(modelRef('openai','same-id'),PROVIDERS,{polza:'polza-key'})).toThrow('OpenAI');
});
