// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MessageBubble} from './MessageBubble';
import {ChatComposer} from './ChatComposer';
import {DynamicUI} from './DynamicUI';
import {responseAssets,imageData,localProvider,validateUIAssets} from '../core/response-assets';
import {validateUIDocument} from '../core/dynamic-ui';
import {applyAppearance,themeAccent} from '../core/theme';
import {DEFAULT_SETTINGS} from '../core/types';
import {analyzeIntent} from '../core/intent';
import {newExecution} from '../core/execution';
vi.mock('../core/research/public-network',async original=>({...await original<object>(),publicImage:vi.fn().mockResolvedValue('data:image/png;base64,AA==')}));
afterEach(cleanup);
const picture={id:'attachment_1',name:'Картинка.png',kind:'image' as const,origin:'attachment' as const,dataUrl:'data:image/png;base64,AA=='};

it('keeps simple conversation free from adaptive tool schemas',()=>{
  expect(analyzeIntent('Привет',[]).groups).not.toContain('interactive');
  expect(analyzeIntent('Что такое график?',[]).groups).not.toContain('interactive');
  expect(analyzeIntent('Построй диаграмму расходов по этим данным',[]).groups).not.toContain('interactive');
  expect(analyzeIntent('Создай интерактивную диаграмму расходов с ползунком',[]).groups).toContain('interactive');
});
it('rejects executable or remote fields in a media component',()=>{
  const base={version:1,title:'Ответ',state:{},components:[{type:'image',asset:'attachment_1'}]};
  expect(validateUIDocument(base).components[0].asset).toBe('attachment_1');
  expect(()=>validateUIAssets(validateUIDocument(base),[])).toThrow(/не найден/);
  expect(()=>validateUIAssets(validateUIDocument(base),[picture])).not.toThrow();
  expect(()=>validateUIDocument({...base,components:[{type:'image',asset:'C:\\secret.png'}]})).toThrow();
  expect(()=>validateUIDocument({...base,components:[{type:'image',asset:'attachment_1',src:'https://example.org/x'}]})).toThrow();
  expect(()=>validateUIDocument({...base,version:2})).toThrow();
  expect(imageData('data:image/svg+xml;base64,AA==')).toBe(false);
  expect(imageData('data:text/html;base64,AA==')).toBe(false);
});
it('opens a real referenced inline image and restores keyboard focus on close',async()=>{
  const user=userEvent.setup();render(<MessageBubble role="assistant" content="Вот материал: ![Картинка](asset:attachment_1)" assets={[picture]}/>);
  const button=screen.getByRole('button',{name:'Открыть изображение: Картинка'});await user.click(button);
  expect(screen.getByRole('dialog',{name:'Картинка.png'})).toBeTruthy();
  await user.keyboard('{Escape}');expect(screen.queryByRole('dialog')).toBeNull();expect(document.activeElement).toBe(button);
});
it('does not resolve a model invented file or render executable HTML',()=>{
  render(<MessageBubble role="assistant" content={'[файл](asset:invented)\n\n<script>window.pwned=true</script>'} assets={[]}/>);
  expect(document.querySelector('script')).toBeNull();expect(screen.queryByRole('button',{name:/файл/})).toBeNull();
});
it('preserves invalid schema text as the fallback and renders ordinary Markdown tables',()=>{
  render(<MessageBubble role="assistant" content={'| A | B |\n|---|---|\n| 1 | 2 |\n\n```dabsteb-ui\n{"version":99}\n```'}/>);
  expect(screen.getByRole('table')).toBeTruthy();expect(screen.getByText('{"version":99}')).toBeTruthy();
});
it('only offers created files after a successful verified native receipt',()=>{
  const run=newExecution();run.events=[{id:'x',runId:run.id,type:'tool',status:'completed',timestamp:1,payload:{summary:'Создание',tool:'create_file',result:JSON.stringify({FullName:'C:\\Temp\\тест.txt',Verified:true})}}];
  const saved=JSON.parse(JSON.stringify(run));expect(responseAssets([],undefined,saved)[0].path).toBe('C:\\Temp\\тест.txt');
  saved.events[0].status='error';expect(responseAssets([],undefined,saved)).toEqual([]);
  saved.events[0].status='completed';saved.events[0].payload.result='{"FullName":"C:\\\\Temp\\\\fake.txt","Verified":false}';expect(responseAssets([],undefined,saved)).toEqual([]);
});
it('updates the total and chart together, then restores saved values',()=>{
  const doc=validateUIDocument({version:1,title:'Бюджет',state:{budget:65000,rent:24000,food:12000,transport:5000,subscriptions:4000},computed:{spent:'rent+food+transport+subscriptions',balance:'budget-spent'},components:[{type:'input',label:'Жильё',bind:'rent'},{type:'calculation',label:'Остаток',value:{ref:'balance'}},{type:'chart',label:'Расходы',series:[{label:'Жильё',value:{ref:'rent'}},{label:'Остаток',value:{ref:'balance'}}]}]});
  let saved={};const onChange=vi.fn(value=>{saved=value;view.rerender(<DynamicUI document={doc} values={value} onChange={onChange}/>);});
  const view=render(<DynamicUI document={doc} onChange={onChange}/>);expect(screen.getAllByText('20 000')).toHaveLength(2);
  fireEvent.change(screen.getByLabelText('Жильё'),{target:{value:'30000'}});expect(screen.getAllByText('14 000')).toHaveLength(2);
  view.unmount();render(<DynamicUI document={doc} values={JSON.parse(JSON.stringify(saved))} onChange={()=>{}}/>);expect(screen.getAllByText('14 000')).toHaveLength(2);
});
it('requires explicit permission before attaching material to an external provider',async()=>{
  const user=userEvent.setup();const send=vi.fn().mockReturnValue(true);render(<ChatComposer draft={null} onCancelEdit={()=>{}} onSend={send} isStreaming={false} onStop={()=>{}} fileDestination="Cloud" externalFiles={1}/>);
  await user.type(screen.getByRole('textbox',{name:'Сообщение'}),'Кратко');await user.click(screen.getByRole('button',{name:'Отправить сообщение'}));expect(send).not.toHaveBeenCalled();
  await user.click(screen.getByRole('checkbox'));await user.click(screen.getByRole('button',{name:'Отправить сообщение'}));expect(send).toHaveBeenCalledOnce();
  expect(localProvider('http://127.0.0.1:11434/api/chat')).toBe(true);expect(localProvider('https://cloud.example/v1')).toBe(false);
});
it('applies Light, Dark and System with motion and preserves a custom accent',()=>{
  applyAppearance({...DEFAULT_SETTINGS,theme:'system',reduceMotion:true},false);expect(document.documentElement.dataset.theme).toBe('light');expect(document.documentElement.dataset.motion).toBe('reduced');
  applyAppearance({...DEFAULT_SETTINGS,theme:'system'},true);expect(document.documentElement.dataset.theme).toBe('dark');
  applyAppearance({...DEFAULT_SETTINGS,theme:'light'},true);expect(document.documentElement.dataset.theme).toBe('light');
  expect(themeAccent('#8ba9a0')).toBe('#dd794e');expect(themeAccent('#aabbcc')).toBe('#aabbcc');
});

it('renews consent when the material changes with the same provider and file count',async()=>{
  const user=userEvent.setup();
  const props={draft:null,onCancelEdit:vi.fn(),onSend:vi.fn(),isStreaming:false,onStop:vi.fn(),fileDestination:'Cloud',externalFiles:1};
  const first={edits:'A'};
  const view=render(<ChatComposer {...props} consentScope={first}/>);
  await user.click(screen.getByRole('checkbox'));
  view.rerender(<ChatComposer {...props} consentScope={first}/>);
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
  view.rerender(<ChatComposer {...props} consentScope={{edits:'B'}}/>);
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
});
