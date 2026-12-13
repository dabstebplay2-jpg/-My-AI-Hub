// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen} from '@testing-library/react';
import {MessageBubble} from './MessageBubble';
import {ProgressiveAnswer} from './ProgressiveAnswer';
import type {AnswerProgress} from '../core/answer-progress';
import type {ResearchReport} from '../core/research/types';
import {fallbackPlan} from '../core/research/planner';
vi.mock('../core/native',()=>({safeWebUrl:(s:string)=>/^https?:/.test(s)?s:null,openWebUrl:vi.fn(),saveTextFile:vi.fn()}));
afterEach(cleanup);
const report:ResearchReport={id:'r',mode:'smart',plan:fallbackPlan('Проверь Ollama API'),sources:[{id:1,title:'API documentation',url:'https://docs.ollama.com/api',snippet:'',quality:'primary',readStatus:'read',score:1,retrievedAt:'2026-11-13'}],documents:[],evidence:[],images:[],videos:[],gaps:[],conflicts:[],providers:[],steps:[],status:'partial',startedAt:'2026-11-13',requests:1,paidRequests:0};
const progress:AnswerProgress={version:1,intro:'Проверю источники и подготовлю сравнение.',status:'Чтение источников',sections:[],finalStarted:false,completed:false,updatedAt:1};
it('updates one assistant message with initial reaction, evidence, streamed draft and final answer',()=>{
  const ui=render(<MessageBubble role="assistant" content="" research={report} answerProgress={progress}/>);expect(screen.getAllByRole('article')).toHaveLength(1);expect(screen.getByText(progress.intro)).toBeTruthy();
  const ready={...progress,sections:[{id:'c',title:'Ollama · HTTP API',markdown:'Есть HTTP API [Источник 1](https://docs.ollama.com/api)',evidenceIds:['e'],updatedAt:2}]};
  ui.rerender(<MessageBubble role="assistant" content="" research={report} answerProgress={ready}/>);expect(screen.getByText('Ollama · HTTP API')).toBeTruthy();expect(screen.getAllByRole('article')).toHaveLength(1);
  ui.rerender(<MessageBubble role="assistant" content="" research={report} answerProgress={{...ready,finalStarted:true,draft:'Потоковый черновик ответа'}}/>);expect(screen.getByText('Потоковый черновик ответа')).toBeTruthy();expect(screen.getByText(/выводы ещё проверяются/)).toBeTruthy();
  ui.rerender(<MessageBubble role="assistant" content="Итоговый проверенный ответ" research={report} answerProgress={{...ready,completed:true,finalStarted:true}}/>);expect(screen.getAllByRole('article')).toHaveLength(1);expect(screen.getByText('Итоговый проверенный ответ')).toBeTruthy();expect(screen.queryByText(progress.intro)).toBeNull();
});
it('shows an explicit evidence revision and never activates an unverified link',()=>{
  render(<ProgressiveAnswer report={report} hasAnswer progress={{...progress,revised:true,completed:true,sections:[{id:'c',title:'Уточнение',markdown:'Исправленный факт [непроверенная ссылка](https://unknown.example)',evidenceIds:['e'],updatedAt:2,revisions:[{markdown:'Предыдущий проверенный фрагмент',timestamp:1}]}]}}/>);
  expect(screen.getByText('Уточнено после проверки источников')).toBeTruthy();expect(screen.getByText('Предыдущий проверенный фрагмент')).toBeTruthy();expect(screen.getByText('Выводы уточнены при проверке источников.')).toBeTruthy();expect(screen.queryByRole('link')).toBeNull();
});
it('does not execute HTML or render remote images from a draft',()=>{
  const {container}=render(<ProgressiveAnswer progress={{...progress,draft:'<script>window.run_command()</script> ![tracking](https://unknown.example/pixel.png)'}} hasAnswer={false}/>);expect(container.querySelector('script')).toBeNull();expect(container.querySelector('img')).toBeNull();
});
