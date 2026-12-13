import {describe,expect,it} from 'vitest';
import {DYNAMIC_UI_PROMPT,evaluateUI,extractUIBlocks,validateUIDocument} from './dynamic-ui';
import {canContinueExecution,executionSummary,newExecution,redactDiagnostic,restoreExecution,upsertExecution} from './execution';
import type {ExecutionEvent} from './execution';
import {newChat,parseWorkspace,EMPTY_STATE,forkChat} from './workspace';
import {contextualWebIntent,webForbidden} from './web-intent';
import {fallbackPlan} from './research/planner';

export const budgetDocument=()=>validateUIDocument(JSON.parse(DYNAMIC_UI_PROMPT.match(/JSON (\{.+?\})\. Адаптируй/)![1]));
describe('DabsteB UI schema',()=>{
  it('reactively calculates the requested 20,000 RUB balance and updates chart refs',()=>{
    const doc=budgetDocument();const before=evaluateUI(doc,{});expect(before.spent).toBe(45000);expect(before.balance).toBe(20000);
    const after=evaluateUI(doc,{rent:30000});expect(after.balance).toBe(14000);expect(after.spent).toBe(51000);
    expect(evaluateUI(doc,{rent:90000}).balance).toBe(-46000);
  });
  it.each([
    {version:2,title:'Future',state:{},components:[]},
    {version:1,title:'Code',state:{},components:[{type:'button',action:{type:'run_command',command:'calc.exe'}}]},
    {version:1,title:'Code',state:{},computed:{x:'fetch("file:///secret")'},components:[]},
    {version:1,title:'Cycle',state:{},computed:{a:'b+1',b:'a+1'},components:[]},
    {version:1,title:'Unknown',state:{},components:[{type:'iframe',url:'https://evil.test'}]},
    {version:1,title:'Prototype',state:JSON.parse('{"__proto__":0}'),components:[]},
  ])('rejects unsupported or executable schemas without executing anything',raw=>expect(()=>validateUIDocument(raw)).toThrow());
  it('keeps invalid and future schema versions as Markdown',()=>{
    expect(extractUIBlocks('```dabsteb-ui\n{"version":99}\n```',1)).toEqual([]);
    const content='Before\n\n```dabsteb-ui\n'+JSON.stringify(budgetDocument())+'\n```\n\nAfter';
    const block=extractUIBlocks(content,3)[0];expect(block.id).toBe('3:ui:1');expect(content.slice(block.start,block.end)).toBe(block.source);
  });
  it('accepts a missing opening quote only for a known JSON key then applies strict validation',()=>{
    const source='```dabsteb-ui\n'+JSON.stringify(budgetDocument()).replace('"value":','value":')+'\n```';
    expect(extractUIBlocks(source,1)).toHaveLength(1);
    expect(extractUIBlocks(source.replace('"version":1','"version":99'),1)).toHaveLength(0);
  });
});
describe('execution history',()=>{
  it('preserves interruption state and handles an unverified mutation across repeated reloads',()=>{
    const run=newExecution();
    const event:ExecutionEvent={id:'write',runId:run.id,type:'tool',status:'running',timestamp:Date.now(),payload:{summary:'Создание файла',tool:'create_file'}};
    const recovered=restoreExecution(upsertExecution(run,event))!;
    expect(recovered).toMatchObject({status:'stopped',recovery:'operation-unverified',events:[{id:'write',status:'stopped'}]});
    expect(canContinueExecution(recovered)).toBe(false);
    expect(restoreExecution(JSON.parse(JSON.stringify(recovered)))).toEqual(recovered);
  });
  it('lets an interrupted read or pending approval continue with the same task identity',()=>{
    const run=newExecution();
    const task={id:'task-id',request:'Прочитай проект',provider:'local',model:'fixture',capabilities:[]};
    const event:ExecutionEvent={id:'step',runId:run.id,type:'tool',status:'running',timestamp:Date.now(),payload:{summary:'Чтение файла',tool:'read_file'}};
    const read=restoreExecution({...run,task,status:'running',events:[event]})!;
    expect(read).toMatchObject({status:'stopped',recovery:'interrupted',task:{id:'task-id'}});
    expect(canContinueExecution(read)).toBe(true);
    const pending=restoreExecution({...run,task,status:'awaiting_approval',events:[{...event,status:'awaiting_approval',payload:{summary:'Ожидается подтверждение',tool:'run_command'}}]})!;
    expect(canContinueExecution(pending)).toBe(true);
  });
  it('updates one event by stable identity and does not complete the whole run after one tool',()=>{
    const run=newExecution();const event={id:'tool-a',runId:run.id,type:'tool' as const,status:'running' as const,timestamp:Date.now(),payload:{summary:'Создание файла'}};
    const first=upsertExecution(run,event);const second=upsertExecution(first,{...event,status:'completed'});
    expect(second.events).toHaveLength(1);expect(second.status).toBe('running');expect(executionSummary(second)).toContain('Работаю');
    expect(restoreExecution(second)?.status).toBe('stopped');
  });
  it('redacts nested secrets, credentials, and configured keys before history rendering',()=>{
    const cleaned=JSON.stringify(redactDiagnostic({authorization:'Bearer abc',arguments:{api_key:'secret',command:'password=foo https://a:b@example.test/?token=bar'},result:'my-actual-key'},['my-actual-key']));
    for(const secret of ['Bearer abc','secret','password=foo','a:b@','token=bar','my-actual-key'])expect(cleaned).not.toContain(secret);
  });
  it('round-trips execution and interactive state through storage, backups and branches',()=>{
    const chat=newChat();chat.messages=[{role:'user',content:'Budget'},{role:'assistant',content:'Answer'}];
    chat.executions={1:{...newExecution(),status:'limited'}};chat.dynamicValues={'1:ui:1':{rent:30000}};chat.artifactVersions={'1:code:1':[{content:'old',timestamp:123}]};
    const restored=parseWorkspace(JSON.parse(JSON.stringify({...EMPTY_STATE,chats:{[chat.id]:chat}}))).chats[chat.id];
    expect(restored.executions?.[1].status).toBe('limited');expect(restored.dynamicValues?.['1:ui:1'].rent).toBe(30000);expect(forkChat(restored,1).artifactVersions).toEqual(chat.artifactVersions);
  });
});
describe('search intent',()=>{
  const history=[{role:'user' as const,content:'Расскажи о Genshin Impact 7.2'},{role:'assistant' as const,content:'Previous answer'}];
  it('resolves repeated short checks to the original topic before contacting search',()=>{
    expect(contextualWebIntent('Проверь ещё раз.',history)).toContain('Genshin');
    expect(fallbackPlan('Проверь ещё раз',history).queries.every(query=>/genshin/i.test(query))).toBe(true);
    expect(contextualWebIntent('Проверь ещё раз',[])).toBe('');
  });
  it('preserves a user opt-out across follow-ups until an explicit web request',()=>{
    const context=[...history,{role:'user' as const,content:'Ничего не ищи в интернете'}];
    expect(webForbidden('Проверь ещё раз',context)).toBe(true);
    expect(webForbidden('Не используй интернет')).toBe(true);
    expect(webForbidden('Найди в интернете Genshin',context)).toBe(false);
    expect(fallbackPlan('Ничего не ищи в интернете',history).queries).toEqual([]);
  });
});
