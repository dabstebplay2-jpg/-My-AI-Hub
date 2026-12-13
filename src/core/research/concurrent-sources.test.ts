import {expect,it,vi} from 'vitest';
import {runResearch,resetResearchCache} from './runtime';
import {analyzeIntent} from '../intent';
import {DEFAULT_SETTINGS} from '../types';
import {searchWeb} from './providers';
import {readPublicPage} from './reader';
import type {ResearchSource} from './types';
import {indexEvidence} from './evidence';
vi.mock('./providers',async original=>({...await original<object>(),searchWeb:vi.fn(),searchMedia:vi.fn().mockResolvedValue([])}));
vi.mock('./reader',async original=>({...await original<object>(),readPublicPage:vi.fn()}));
it('commits all parallel read results even when evidence progress replaces the source objects',async()=>{
 resetResearchCache();const question='Найди гайд по продукту Nebula Engine: требования, настройка и ограничения';const task=analyzeIntent(question);
 const sources:ResearchSource[]=Array.from({length:6},(_,i)=>({id:i+1,title:'Nebula Engine documentation '+i,url:'https://docs'+i+'.example.org/nebula-engine/'+i,snippet:'Nebula Engine requirements setup features',quality:'secondary',score:1,readStatus:'snippet',retrievedAt:'2026-11-14'}));
 vi.mocked(searchWeb).mockResolvedValue(sources);
 vi.mocked(readPublicPage).mockImplementation(async url=>({url,title:'Nebula Engine documentation',text:'Nebula Engine is a product with a local API. Its requirements and setup are documented on this page.',headings:[],tables:[],sections:[{title:'Requirements',text:'Nebula Engine requires a local runtime and explicit configuration.'},{title:'Setup',text:'Nebula Engine reads a configuration selected at startup.'},{title:'Features and limitations',text:'Nebula Engine provides a local API with documented limitations.'}],retrievedAt:'2026-11-14',status:'read',pages:1}));
 const counts:number[]=[];const report=await runResearch({question,task,mode:'smart',settings:{...DEFAULT_SETTINGS,searchOptions:{includeImages:false,includeVideos:false,paidRequestLimit:0}},signal:new AbortController().signal,onUpdate:r=>counts.push(r.sources.filter(s=>s.readStatus==='read').length)});
 expect(report.sources.filter(s=>s.readStatus==='read'),JSON.stringify({reads:vi.mocked(readPublicPage).mock.calls.length,documents:report.documents.length,sources:report.sources.map(s=>[s.id,s.url,s.readStatus]),counts})).toHaveLength(6);expect(report.documents.filter(d=>d.status==='read')).toHaveLength(6);expect(report.sources.every(s=>s.entityMatch?.status==='matched')).toBe(true);expect(Math.max(...counts)).toBe(6);
 const stale={...report,sources:report.sources.map(s=>({...s,readStatus:'snippet' as const}))};expect(indexEvidence(stale).sources.every(s=>s.readStatus==='read')).toBe(true);expect(stale.sources.every(s=>s.readStatus==='snippet')).toBe(true);
});
