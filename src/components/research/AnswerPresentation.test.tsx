// @vitest-environment jsdom
import {cleanup,render,screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach,expect,it,vi} from 'vitest';
import {MessageBubble} from '../MessageBubble';
import {fallbackPlan} from '../../core/research/planner';
import {openWebUrl} from '../../core/native';
import type {ResearchReport} from '../../core/research/types';
vi.mock('../../core/native',async original=>({...await original<object>(),openWebUrl:vi.fn(async()=>{}),saveTextFile:vi.fn()}));
afterEach(cleanup);
function report():ResearchReport{return {id:'ui-answer',mode:'smart',plan:fallbackPlan('Как работает Python?'),sources:[{id:1,url:'https://www.python.org/about/',title:'Python',snippet:'',score:1,quality:'primary',readStatus:'read',retrievedAt:'2026-11-15'}],documents:[],evidence:[],images:[],videos:[],gaps:['Один источник недоступен.'],conflicts:[],providers:[],steps:[],status:'partial',startedAt:'2026-11-15',finishedAt:'2026-11-15',requests:12,paidRequests:0,answerGeneration:{status:'error',retryable:true,attempts:1,error:'network reset'}};}
it('puts the substantive answer before collapsed diagnostics and offers regeneration without searching',async()=>{
 const retry=vi.fn();const view=render(<MessageBubble role="assistant" content="Python — язык программирования. Он используется для разных задач." research={report()} onRegenerate={retry}/>);
 const answer=view.container.querySelector('.message-text')!,process=view.container.querySelector('details.search-process') as HTMLDetailsElement;
 expect(answer.textContent).toContain('Python — язык');expect(answer.compareDocumentPosition(process)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();expect(process.open).toBe(false);expect(answer.textContent).not.toContain('network reset');
 await userEvent.click(screen.getByText(/Поиск завершён частично/));await userEvent.click(screen.getByRole('button',{name:'Сформировать ответ без нового поиска'}));expect(retry).toHaveBeenCalledTimes(1);
});
it('opens a citation to a known source even when it has a fragment or tracking parameters',async()=>{
 render(<MessageBubble role="assistant" content="Python — язык программирования. [1](https://www.python.org/about/?utm_source=research#documentation)" research={report()}/>);
 await userEvent.click(screen.getByRole('link',{name:'python.org'}));expect(openWebUrl).toHaveBeenCalledWith('https://www.python.org/about/?utm_source=research#documentation');
});
it('does not render empty numbered list rows and retains meaningful list items and code',()=>{
 const {container}=render(<MessageBubble role="assistant" content={'1.\n2.\n3. Подтверждённый пункт.\n\n```text\n1.\n2.\n```'}/>);
 expect(container.querySelectorAll('li')).toHaveLength(1);expect(container.querySelector('li')?.textContent).toContain('Подтверждённый пункт');expect(container.querySelector('pre')?.textContent).toContain('1.\n2.');
});
