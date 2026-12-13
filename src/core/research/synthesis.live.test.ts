import {privateFixturePath,readPrivateFixture} from '../fixtures/private-live-input';
import {writeFileSync} from 'node:fs';
import {expect,it,vi} from 'vitest';
import {getProvider} from '../../config/providers';
import {synthesizeResearch,answerEvidence} from './synthesis';
import {restoreResearch} from './restore';
import {discoverReasoning} from '../reasoning';
import type {AnswerGeneration} from './types';
import type {RequestContextDiagnostic} from '../providers/openai-compatible';
vi.mock('../native',async original=>({...await original<object>(),request:(url:string,options:RequestInit)=>fetch(url,options)}));
it.skipIf(process.env.DABSTEB_SYNTHESIS_LIVE!=='1'||!privateFixturePath('research-answer-fix-2026-11-15/reproduction-before.json'))('answers the exact saved research using a real local model or a recoverable cited fallback without repeating search',async()=>{
 const fixture=JSON.parse(readPrivateFixture('research-answer-fix-2026-11-15/reproduction-before.json').replace(/^\uFEFF/,''));const report=restoreResearch(fixture.report)!;
 const provider=getProvider('ollama'),model=process.env.DABSTEB_SYNTHESIS_MODEL||'lfm2.5:24b',signal=AbortSignal.timeout(150000),states:AnswerGeneration[]=[];let context:RequestContextDiagnostic|undefined;
 const capability=await discoverReasoning(provider,model,'',signal);const off=capability?.choices.find(c=>c.value===false||c.id==='off');
 let draft='';const started=Date.now();const result=await synthesizeResearch(report,{endpoint:provider.endpoint,providerId:provider.id,protocol:provider.protocol,model,signal,reasoning:off?{capability,choice:off.id}:undefined,onRequest:d=>{context=d;}},{onUpdate:s=>states.push(s),draft:s=>{draft=s;}});
 writeFileSync('artifacts/research-answer-fix-2026-11-15/live-synthesis-'+(model.startsWith('lfm')?'lfm':'qwen')+'.json',JSON.stringify({model,elapsedMs:Date.now()-started,evidenceCandidates:answerEvidence(report).length,states,context,result,visibleDraft:{characters:draft.length},originalAnswer:fixture.answerBefore,note:'Real local generation over saved public documents. No new web search and no paid provider calls. An error state explicitly means the result is the cited fallback, not a successful model generation.'},null,2));
 expect(result.text.length).toBeGreaterThan(150);expect(result.text).toMatch(/баннер|молитв/iu);expect(result.text).toMatch(/\]\(https?:/);expect(result.text).not.toContain('Дальнейшее исследование недоступно');if(process.env.DABSTEB_EXPECT_MODEL_SYNTHESIS==='1')expect(states.at(-1)?.status).not.toBe('error');else if(states.at(-1)?.status==='error')expect(states.at(-1)?.retryable).toBe(true);if(context)expect(context.estimatedInputTokens+context.outputLimit+context.safetyReserve!).toBeLessThanOrEqual(context.availableWindow!);else expect(states.at(-1)).toMatchObject({status:'error',retryable:true});
},165000);
