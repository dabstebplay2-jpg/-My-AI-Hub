import {afterEach,expect,it,vi} from 'vitest';
import type {ChatMessage} from '../providers/openai-compatible';
import {streamChat} from '../providers/openai-compatible';
import {analyzeIntent} from '../intent';
import {contextualWebIntent,webForbidden} from '../web-intent';
import {resolveRequest} from '../auto-route';
import {cleanSearchIntent} from '../search-policy';
import {fallbackPlan,planSearch,queryRelevant} from './planner';
vi.mock('../providers/openai-compatible',async original=>({...await original<object>(),streamChat:vi.fn()}));
afterEach(()=>vi.resetAllMocks());
const model={endpoint:'http://fixture',model:'fixture'};
const history=(topic:string):ChatMessage[]=>[{role:'user',content:topic},{role:'assistant',content:'Предыдущий ответ может содержать неверную тему: автомобили.'}];

it.each([
  ['Найди информацию о Кастории из Honkai Star Rail','найди много информации',/Castorice|Кастори/iu],
  ['Найди информацию о телескопе Джеймс Уэбб','найди подробнее',/Уэбб/iu],
  ['Найди документацию PostgreSQL','поищи ещё',/PostgreSQL/iu],
  ['Найди сведения о вулкане Этна','найди больше информации',/Этна/iu],
  ['Find information about the Rosetta spacecraft','please search for more details',/Rosetta/iu],
])('shares the resolved topic between route and planner: %s',async(topic,followup,anchor)=>{
  const past=history(topic),first=analyzeIntent(topic);
  const task=analyzeIntent(followup,past,first);
  expect(task.followUp).toBe(true);expect(task.id).toBe(first.id);
  expect(task.rootQuestion).toBe(topic);expect(task.question).toContain(cleanSearchIntent(followup));
  expect(contextualWebIntent(followup,past)).toMatch(anchor);
  const route=await resolveRequest(followup,'on',model,false,past,false,task);
  expect(route.kind).toBe('tool');if(route.kind==='tool')expect(JSON.stringify(route.args)).toMatch(anchor);
  for(const mode of ['fast','smart','deep'] as const){
    const plan=fallbackPlan(task.question,past,mode,task.clock,task);
    expect(plan.intent).toContain(cleanSearchIntent(followup));
    expect(plan.queries.length).toBeGreaterThan(0);
    expect(plan.queries.every(q=>anchor.test(q)&&queryRelevant(q,plan.intent))).toBe(true);
    expect(queryRelevant('много информации',plan.intent)).toBe(false);
    expect(queryRelevant('автомобили и машины',plan.intent)).toBe(false);
    expect(queryRelevant('много информации о машинах',task.question)).toBe(false);
  }
});
it('restores a chain from user history and starts a new task for explicit subjects',()=>{
  const past=history('Найди сведения о телескопе Euclid');
  past.push({role:'user',content:'найди подробнее'},{role:'assistant',content:'Детали'},{role:'user',content:'поищи ещё'});
  const task=analyzeIntent('собери дополнительные материалы',past);
  expect(task.rootQuestion).toContain('Euclid');
  for(const text of ['Найди больше информации о PostgreSQL','Теперь найди сведения о вулкане Этна','Find more details about Rosetta']){
    const next=analyzeIntent(text,past,task);expect(next.followUp).toBe(false);expect(next.id).not.toBe(task.id);
    const plan=fallbackPlan(text,past,'smart',next.clock,next);
    expect(plan.intent).not.toContain('Euclid');expect(plan.queries.join(' ')).not.toContain('Euclid');
  }
});
it('rejects unanchored and unrelated model queries without changing the task',async()=>{
  vi.mocked(streamChat).mockImplementation(async function*(){yield {type:'content',text:JSON.stringify({queries:['много информации','автомобили','Euclid telescope mission documentation']})};});
  const past=history('Найди сведения о телескопе Euclid');
  const task=analyzeIntent('найди больше информации',past);
  const plan=await planSearch(task.question,past,'smart',model,task);
  expect(plan.queries.length).toBeGreaterThan(0);
  expect(plan.queries.every(q=>queryRelevant(q,plan.intent))).toBe(true);
  expect(plan.queries.join(' ')).not.toMatch(/автомобили/);
  expect(plan.queries).not.toContain('много информации');
  expect(JSON.stringify(vi.mocked(streamChat).mock.calls[0][0].messages)).toContain('Euclid');
});
it('keeps task prohibitions for refinements, resets them for a new subject, and respects chat prohibitions',async()=>{
  const past=history('Расскажи про Euclid. Ничего не ищи в интернете');
  for(const followup of ['найди много информации','найди подробнее','поищи ещё','найди больше информации']){
    expect(webForbidden(followup,past)).toBe(true);
    expect(analyzeIntent(followup,past).noWeb).toBe(true);
    expect(await resolveRequest(followup,'on',model,false,past)).toEqual({kind:'chat'});
    expect(fallbackPlan(followup,past).queries).toEqual([]);
  }
  expect(webForbidden('Найди документацию PostgreSQL',past)).toBe(false);
  expect(webForbidden('Расскажи о телескопе Hubble',history('Во всём этом чате ничего не ищи в интернете'))).toBe(true);
  expect(webForbidden('Найди в интернете документацию PostgreSQL',past)).toBe(false);
  expect(await resolveRequest('найди много информации','on',model)).toEqual({kind:'chat'});
});
