// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach,expect,it,vi } from 'vitest';
import { cleanup,render,screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DynamicUI } from './DynamicUI';
import { MessageBubble } from './MessageBubble';
import { WorkPanel,InlineWork } from './WorkPanel';
import { DYNAMIC_UI_PROMPT,parseUIJSON,validateUIDocument,type UIValues } from '../core/dynamic-ui';
import { newExecution } from '../core/execution';

afterEach(cleanup);
it('plays a real seven-kingdom turn and selects editable resources without generated scripts',async()=>{
  const user=userEvent.setup();const doc=parseUIJSON(JSON.stringify({version:1,template:'kingdoms',title:'Мир',kingdoms:Array.from({length:7},(_,index)=>({name:'Королевство '+(index+1),food:1000,gold:500,population:100,production:120}))}));
  let saved:UIValues={};function Harness(){const [values,setValues]=useState<UIValues>({});return <DynamicUI document={doc} values={values} onChange={next=>{saved=next;setValues(next);}}/>;}
  render(<Harness/>);await user.click(screen.getByRole('button',{name:'Следующий ход'}));expect(saved).toMatchObject({turn:1,food0:1020,food6:1020});
  await user.click(screen.getByRole('tab',{name:'Королевство 7'}));expect((screen.getByRole('spinbutton',{name:'Еда · Королевство 7'}) as HTMLInputElement).value).toBe('1020');
  await user.click(screen.getByRole('button',{name:'Сбросить'}));expect((screen.getByRole('spinbutton',{name:'Еда · Королевство 7'}) as HTMLInputElement).value).toBe('1000');
});
it('shows approval inside the assistant message even while its activity history is collapsed',async()=>{
  const user=userEvent.setup();const run={...newExecution(),status:'awaiting_approval' as const};const approve=vi.fn(),stop=vi.fn();
  render(<MessageBubble role="assistant" content="" workStatus={<InlineWork run={run} autoExpand={false} onStop={stop} approval={<button onClick={approve}>Разрешить действие</button>}/>}/>);
  const approval=screen.getByRole('button',{name:'Разрешить действие'});expect(approval.closest('article, .message')).toBeTruthy();
  await user.click(approval);expect(approve).toHaveBeenCalledTimes(1);expect(stop).not.toHaveBeenCalled();
});
it('runs bounded local transitions and restores the changed simulator state',async()=>{
  const user=userEvent.setup();const doc=validateUIDocument({version:1,title:'Симулятор',state:{turn:0,food:100},computed:{double:'food*2'},components:[{type:'calculation',label:'Запасы',value:{ref:'food'}},{type:'button',label:'Следующий ход',action:{type:'update',expressions:{turn:'turn+1',food:'food+10'}}}]});
  let saved:UIValues={};function Harness(){const [values,setValues]=useState<UIValues>({});return <DynamicUI document={doc} values={values} onChange={next=>{saved=next;setValues(next);}}/>;}
  const rendered=render(<Harness/>);await user.click(screen.getByRole('button',{name:'Следующий ход'}));expect(screen.getByLabelText('Запасы').textContent).toBe('110');
  rendered.unmount();render(<DynamicUI document={doc} values={JSON.parse(JSON.stringify(saved))} onChange={()=>{}}/>);expect(screen.getByLabelText('Запасы').textContent).toBe('110');
});
const budget=()=>validateUIDocument(JSON.parse(DYNAMIC_UI_PROMPT.match(/JSON (\{.+?\})\. Адаптируй/)![1]));
it('renders a real budget component inside Markdown and updates total and chart together',async()=>{
  const user=userEvent.setup();
  function Harness(){const [values,setValues]=useState<Record<string,UIValues>>({});return <MessageBubble role="assistant" content={'Ваш бюджет:\n\n```dabsteb-ui\n'+JSON.stringify(budget())+'\n```'} messageIndex={1} dynamicValues={values} onDynamicChange={(id,value)=>setValues(old=>({...old,[id]:value}))}/>;}
  render(<Harness/>);
  const output=screen.getByLabelText('Остаток');expect(output.textContent?.replace(/\s/g,'')).toBe('20000₽');
  const rent=screen.getByRole('spinbutton',{name:'Жильё'});await user.clear(rent);await user.type(rent,'30000');
  expect(output.textContent?.replace(/\s/g,'')).toBe('14000₽');
  expect(screen.getByRole('figure',{name:'Диаграмма'}).textContent?.replace(/\s/g,'')).toContain('Расходы51000₽Остаток14000₽');
  await user.click(screen.getByRole('button',{name:'Сбросить'}));expect(output.textContent?.replace(/\s/g,'')).toBe('20000₽');
});
it('renders every catalog interaction and only permitted local button actions',async()=>{
  const user=userEvent.setup();const doc=validateUIDocument({version:1,title:'Catalog',state:{n:20,enabled:true,name:'Test'},computed:{double:'n*2'},components:[{type:'tabs',tabs:[{label:'Controls',children:[{type:'slider',label:'Scale',bind:'n',min:0,max:100},{type:'toggle',label:'Enabled',bind:'enabled'},{type:'input',label:'Name',bind:'name',inputType:'text'},{type:'progress',label:'Progress',value:{ref:'double'},max:200},{type:'button',label:'Set 40',action:{type:'set',values:{n:40}}}]},{label:'Data',children:[{type:'details',label:'More',children:[{type:'card',label:'Card',text:'{{name}}',value:{ref:'double'}}]},{type:'table',columns:['Value'],rows:[[{ref:'double'}]]}]}]}]});
  function Harness(){const [values,setValues]=useState<UIValues>({});return <DynamicUI document={doc} values={values} onChange={setValues}/>;}render(<Harness/>);
  await user.click(screen.getByRole('button',{name:'Set 40'}));expect(screen.getByRole('progressbar').getAttribute('value')).toBe('80');
  await user.click(screen.getByRole('tab',{name:'Data'}));expect(screen.getByRole('cell').textContent).toBe('80');
  await user.click(screen.getByText('More'));expect(screen.getByText('Test')).toBeTruthy();
});
it('closing or collapsing work history never stops a task and hides diagnostic details by default',async()=>{
  const user=userEvent.setup();const run=newExecution();run.status='running';run.events=[{id:'one',runId:run.id,type:'tool',status:'running',timestamp:Date.now(),payload:{summary:'Создание файла',tool:'create_file',arguments:{password:'do-not-display'}}}];
  const close=vi.fn(),stop=vi.fn();render(<WorkPanel runs={{1:run}} selected={1} onSelect={()=>{}} onClose={close} onStop={stop}/>);
  expect(screen.getAllByText('Создание файла')).toHaveLength(1);expect(screen.queryByText('do-not-display')).toBeNull();
  await user.click(screen.getByRole('button',{name:'Свернуть панель'}));expect(stop).not.toHaveBeenCalled();await user.click(screen.getByRole('button',{name:'Развернуть панель'}));
  await user.click(screen.getByRole('button',{name:'Закрыть панель Работаю'}));expect(close).toHaveBeenCalledTimes(1);expect(stop).not.toHaveBeenCalled();
});
