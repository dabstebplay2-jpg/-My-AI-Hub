import {beforeEach,describe,expect,it,vi} from 'vitest';
import {DEFAULT_SETTINGS,type AppSettings} from '../types';
import {request} from '../native';
import {fallbackPlan} from './planner';
import {makeBudget,searchWeb,resetSearchCaches} from './providers';
import {runResearch,resetResearchCache} from './runtime';
import {mergeResearchReports} from './session';
import type {PublicFetcher} from './public-network';
import type {ResearchReport} from './types';
vi.mock('../native',async original=>({...await original<object>(),request:vi.fn()}));

const encoder=new TextEncoder();
const manhwaRows=Array.from({length:12},(_,index)=>({url:`https://site${index}.example.org/manhwa-${index}`,title:`Popular Korean manhwa rankings November 2026 ${index}`,content:'Korean manhwa readership rankings and descriptions of real titles',publishedDate:'2026-11-02'}));
const ddgHtml=`<html><body>${manhwaRows.slice(0,4).map(row=>`<a class="result__a" href="${row.url}">${row.title}</a>`).join('')}</body></html>`;
const article=(title:string,body:string)=>`<html><head><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
const pageFixture=article('Popular Korean manhwa','<p>'+('Useful manhwa facts for the fixture. '.repeat(6))+'</p>');
const fetcher:PublicFetcher=async url=>({url,mime:'text/html',bytes:encoder.encode(pageFixture)});
const settings=():AppSettings=>({...structuredClone(DEFAULT_SETTINGS),searchOptions:{paidRequestLimit:0,includeImages:false,includeVideos:false}});
const signal=()=>new AbortController().signal;
const plan=()=>fallbackPlan('Популярные манхвы 2026',[],'smart');
const calls=(pattern:RegExp)=>vi.mocked(request).mock.calls.filter(([url])=>pattern.test(String(url))).length;
const SEARXNG=/:6080/,PURILI=/puri\.li/,DDG=/duckduckgo\.com/;

beforeEach(()=>{vi.resetAllMocks();resetSearchCaches();resetResearchCache();});

describe('search provider fallback robustness',()=>{
  it('switches to Purili when SearXNG refuses the connection and reports network_error',async()=>{
    vi.mocked(request).mockImplementation(async url=>{if(SEARXNG.test(String(url)))throw new TypeError('fetch failed');return Response.json({results:manhwaRows});});
    const budget=makeBudget('smart',0);const sources=await searchWeb(plan(),settings(),'smart',12,budget,signal());
    expect(sources.length).toBeGreaterThan(0);expect(sources.some(source=>source.provider==='purili')).toBe(true);
    expect(budget.states.get('searxng')?.status).toBe('network_error');expect(budget.states.get('purili')?.status).toBe('available');
  });
  it('does not blindly retry HTTP 403 and reports it unavailable with the status code',async()=>{
    vi.mocked(request).mockImplementation(async url=>{if(SEARXNG.test(String(url)))throw new TypeError('fetch failed');return new Response('blocked',{status:403});});
    const budget=makeBudget('smart',0);const sources=await searchWeb(plan(),settings(),'smart',12,budget,signal());
    expect(sources).toHaveLength(0);
    expect(budget.states.get('purili')?.status).toBe('unavailable');expect(budget.states.get('purili')?.message).toBe('HTTP 403');
    expect(budget.states.get('duckduckgo')?.status).toBe('unavailable');
    // A permanent 403 must not be retried within one query; concurrent queries
    // that already passed the cooldown check may each issue one request.
    expect(calls(PURILI)).toBeLessThanOrEqual(3);expect(calls(DDG)).toBeLessThanOrEqual(5);
  });
  it('switches to DuckDuckGo when Purili answers HTTP 429 and reports rate_limited',async()=>{
    vi.mocked(request).mockImplementation(async url=>{const target=String(url);if(SEARXNG.test(target))throw new TypeError('fetch failed');if(PURILI.test(target))return new Response('limited',{status:429});return new Response(ddgHtml,{headers:{'Content-Type':'text/html'}});});
    const budget=makeBudget('smart',0);const sources=await searchWeb(plan(),settings(),'smart',12,budget,signal());
    expect(sources.length).toBeGreaterThan(0);expect(sources.some(source=>source.provider==='duckduckgo')).toBe(true);
    expect(budget.states.get('purili')?.status).toBe('rate_limited');
  });
  it('classifies a provider timeout, reports it, and keeps searching with the reserve',async()=>{
    const timeout=()=>new DOMException('The operation was aborted due to timeout','TimeoutError');
    vi.mocked(request).mockImplementation(async url=>{const target=String(url);if(SEARXNG.test(target))throw new TypeError('fetch failed');if(PURILI.test(target))throw timeout();return new Response(ddgHtml,{headers:{'Content-Type':'text/html'}});});
    const budget=makeBudget('smart',0);const sources=await searchWeb(plan(),settings(),'smart',12,budget,signal());
    expect(sources.length).toBeGreaterThan(0);expect(sources.some(source=>source.provider==='duckduckgo')).toBe(true);
    expect(budget.states.get('purili')?.status).toBe('timeout');
  });
  it('moves on to the reserve when SearXNG answers with an empty result set',async()=>{
    vi.mocked(request).mockImplementation(async url=>{if(SEARXNG.test(String(url)))return Response.json({results:[]});return Response.json({results:manhwaRows});});
    const budget=makeBudget('smart',0);const sources=await searchWeb(plan(),settings(),'smart',12,budget,signal());
    expect(sources.length).toBeGreaterThan(0);expect(sources.some(source=>source.provider==='purili')).toBe(true);
    expect(budget.states.get('searxng')?.status).toBe('empty');
  });
  it('does not spend the whole budget retrying one failing provider across concurrent queries',async()=>{
    vi.mocked(request).mockImplementation(async url=>{if(SEARXNG.test(String(url)))throw new TypeError('fetch failed');return Response.json({results:manhwaRows});});
    const repeated=plan();repeated.queries=['популярные манхвы 2026','популярные манхвы 2026','популярные манхвы 2026','популярные манхвы 2026','популярные манхвы 2026'];
    const budget=makeBudget('smart',0);await searchWeb(repeated,settings(),'smart',12,budget,signal());
    // Three queries run concurrently before the cooldown can propagate, so each
    // may still spend its two attempts; later queries must be skipped entirely.
    expect(calls(SEARXNG)).toBeLessThanOrEqual(6);expect(calls(SEARXNG)).toBeGreaterThan(0);
    // Identical queries issued concurrently all miss the result cache in flight.
    expect(calls(PURILI)).toBeLessThanOrEqual(3);
  });
  it('honors the per-provider deadline even if the transport ignores AbortSignal',async()=>{
    vi.mocked(request).mockImplementation(async url=>{const target=String(url);if(SEARXNG.test(target))return new Promise<never>(()=>{});return new Response('blocked',{status:403});});
    const budget=makeBudget('fast',0);const sources=await searchWeb(plan(),settings(),'fast',12,budget,signal());
    expect(sources).toHaveLength(0);
    expect(budget.states.get('searxng')?.status).toBe('timeout');
  },15000);
  it('reports per-provider diagnostics of the observed incident and still returns sources',async()=>{
    // Purili answers with a partial result set, so the chain still reaches
    // DuckDuckGo, which is blocked with HTTP 403 in the observed incident.
    vi.mocked(request).mockImplementation(async url=>{const target=String(url);if(SEARXNG.test(target))throw new TypeError('fetch failed');if(PURILI.test(target))return Response.json({results:manhwaRows.slice(0,3)});return new Response('blocked',{status:403});});
    const report=await runResearch({question:'Популярные манхвы 2026',mode:'smart',settings:settings(),signal:signal(),fetcher});
    expect(report.sources.length).toBeGreaterThan(0);
    expect(report.providers.find(state=>state.provider==='searxng')?.status).toBe('network_error');
    expect(report.providers.find(state=>state.provider==='purili')?.status).toBe('available');
    expect(report.providers.find(state=>state.provider==='duckduckgo')?.status).toBe('unavailable');
    // Search attempts are wired into the report and mirror real transport calls.
    expect(report.attempts).toBe(vi.mocked(request).mock.calls.length);
  });
});

describe('dual attempt accounting',()=>{
  const singleQuery=()=>{const one=plan();one.queries=[one.queries[0]];return one;};
  it('counts every transport attempt and never refunds it when all free providers fail',async()=>{
    vi.mocked(request).mockImplementation(async()=>{throw new TypeError('fetch failed');});
    const budget=makeBudget('fast',0);const sources=await searchWeb(singleQuery(),settings(),'fast',12,budget,signal());
    expect(sources).toHaveLength(0);
    // Three free providers × two attempts = six transport calls; the failed
    // visits refunded their useful-work charges but not the attempt counter.
    expect(budget.requests).toBe(0);expect(budget.attempts).toBe(6);
    expect(budget.attempts).toBe(vi.mocked(request).mock.calls.length);
  });
  it('reaches a live reserve behind two dead providers and does not refund its charge',async()=>{
    vi.mocked(request).mockImplementation(async url=>{const target=String(url);if(SEARXNG.test(target)||PURILI.test(target))throw new TypeError('fetch failed');return new Response(ddgHtml,{headers:{'Content-Type':'text/html'}});});
    const budget=makeBudget('fast',0);const sources=await searchWeb(singleQuery(),settings(),'fast',12,budget,signal());
    expect(sources.some(source=>source.provider==='duckduckgo')).toBe(true);
    expect(budget.requests).toBe(1);expect(budget.paidRequests).toBe(0);
    // searxng ×2 + purili ×2 failures and one successful DuckDuckGo answer.
    expect(budget.attempts).toBe(5);expect(budget.attempts).toBe(vi.mocked(request).mock.calls.length);
  });
  it('a refunded failure does not reduce the attempt counter',async()=>{
    vi.mocked(request).mockImplementation(async url=>{if(SEARXNG.test(String(url)))throw new TypeError('fetch failed');return Response.json({results:manhwaRows});});
    const budget=makeBudget('fast',0);const sources=await searchWeb(singleQuery(),settings(),'fast',12,budget,signal());
    expect(sources.some(source=>source.provider==='purili')).toBe(true);
    // SearXNG failed twice (charge refunded), purili answered once (charged).
    expect(budget.requests).toBe(1);expect(budget.attempts).toBe(3);
    expect(budget.attempts).toBe(vi.mocked(request).mock.calls.length);
  });
  it('counts paid attempts in both attempts and paidRequests without refunding either',async()=>{
    const configured=settings();configured.apiKeys.brave='private-test-key';
    vi.mocked(request).mockImplementation(async url=>{const target=String(url);if(SEARXNG.test(target))throw new TypeError('fetch failed');if(PURILI.test(target))return new Response('limited',{status:429});if(target.includes('brave.com'))return Response.json({web:{results:manhwaRows}});throw new TypeError('fetch failed');});
    const budget=makeBudget('fast',2);const sources=await searchWeb(singleQuery(),configured,'fast',12,budget,signal());
    expect(sources.some(source=>source.provider==='brave')).toBe(true);
    // searxng ×2 failures, purili ×1 rate limit, one successful paid answer.
    expect(budget.attempts).toBe(4);expect(budget.paidRequests).toBe(1);expect(budget.requests).toBe(1);
    expect(budget.attempts).toBe(vi.mocked(request).mock.calls.length);
  });
  it('a repeated search makes zero new attempts: cache and cooldown hits are not transport calls',async()=>{
    vi.mocked(request).mockImplementation(async url=>{if(SEARXNG.test(String(url)))throw new TypeError('fetch failed');return Response.json({results:manhwaRows});});
    const repeated=plan();repeated.queries=['популярные манхвы 2026','популярные манхвы 2026','популярные манхвы 2026','популярные манхвы 2026','популярные манхвы 2026'];
    const first=makeBudget('smart',0);await searchWeb(repeated,settings(),'smart',12,first,signal());
    const attemptsAfterFirst=vi.mocked(request).mock.calls.length;expect(first.attempts).toBe(attemptsAfterFirst);
    const second=makeBudget('smart',0);await searchWeb(repeated,settings(),'smart',12,second,signal());
    expect(vi.mocked(request).mock.calls.length).toBe(attemptsAfterFirst);expect(second.attempts).toBe(0);
  });
  it('never exceeds maxAttempts even when every provider keeps failing',async()=>{
    vi.mocked(request).mockImplementation(async()=>{throw new TypeError('fetch failed');});
    const repeated=plan();repeated.queries=[repeated.queries[0],repeated.queries[0]];
    const budget=makeBudget('fast',0);budget.maxAttempts=8;
    const sources=await searchWeb(repeated,settings(),'fast',12,budget,signal());
    expect(sources).toHaveLength(0);
    expect(budget.attempts).toBeLessThanOrEqual(8);expect(budget.requests).toBe(0);
    expect(budget.attempts).toBe(vi.mocked(request).mock.calls.length);
  });
  it('a hard attempt cap stops a single chain deterministically',async()=>{
    vi.mocked(request).mockImplementation(async()=>{throw new TypeError('fetch failed');});
    const budget=makeBudget('fast',0);budget.maxAttempts=4;
    const sources=await searchWeb(singleQuery(),settings(),'fast',12,budget,signal());
    expect(sources).toHaveLength(0);
    // searxng ×2 then purili ×2 exhaust the cap before DuckDuckGo is visited.
    expect(budget.attempts).toBe(4);expect(calls(DDG)).toBe(0);expect(budget.requests).toBe(0);
    expect(budget.attempts).toBe(vi.mocked(request).mock.calls.length);
  });
  it('a pinned provider order does not starve the fallback either',async()=>{
    const configured=settings();configured.searchProvider='purili';
    vi.mocked(request).mockImplementation(async url=>{const target=String(url);if(PURILI.test(target)||SEARXNG.test(target))throw new TypeError('fetch failed');return new Response(ddgHtml,{headers:{'Content-Type':'text/html'}});});
    const budget=makeBudget('fast',0);const sources=await searchWeb(singleQuery(),configured,'fast',12,budget,signal());
    expect(sources.some(source=>source.provider==='duckduckgo')).toBe(true);
    expect(budget.requests).toBe(1);expect(budget.attempts).toBe(5);
    expect(budget.attempts).toBe(vi.mocked(request).mock.calls.length);
  });
  it('merges attempt statistics across research sessions',()=>{
    const plan=fallbackPlan('Популярные манхвы 2026',[],'smart');
    const base=(requests:number,paid:number,attempts:number):ResearchReport=>({id:crypto.randomUUID(),mode:'smart',plan,sources:[],documents:[],evidence:[],images:[],videos:[],gaps:[],conflicts:[],providers:[],steps:[],status:'partial',startedAt:new Date().toISOString(),requests,paidRequests:paid,attempts});
    const merged=mergeResearchReports(base(3,1,12),base(5,0,18));
    expect(merged.attempts).toBe(30);expect(merged.requests).toBe(8);expect(merged.paidRequests).toBe(1);
    // Reports produced before the field existed must not zero the counter.
    const partial=mergeResearchReports(base(1,0,3),{...base(2,0,5),attempts:undefined});
    expect(partial.attempts).toBe(3);
  });
});
