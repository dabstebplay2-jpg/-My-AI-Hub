// @vitest-environment jsdom
import {render,screen,fireEvent,cleanup} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {InlineWork} from './WorkPanel';
import {newExecution,restoreExecution} from '../core/execution';
import {chatCapabilityDiagnostics,type ChatToolRuntime} from '../core/chat-tools';
import {webPolicy} from '../core/web-intent';
import {DEFAULT_SETTINGS} from '../core/types';
afterEach(cleanup);
it('renders and restores the actual reason for unavailable web tools in technical details',()=>{
 const policy=webPolicy('Проверь ещё раз',[{role:'user',content:'Ничего не ищи в интернете.'}]);
 const runtime:ChatToolRuntime={settings:()=>DEFAULT_SETTINGS,directory:null,signal:new AbortController().signal,mode:'chat',regenerate:false,searchEnabled:false,webForbidden:true,webPolicy:policy,command:vi.fn()};
 const run=newExecution();run.status='partial';run.events=[{id:run.id+':registry',runId:run.id,type:'system',status:'completed',timestamp:Date.now(),payload:{summary:'Доступность инструментов',result:JSON.stringify(chatCapabilityDiagnostics(runtime))}}];
 render(<InlineWork run={restoreExecution(JSON.parse(JSON.stringify(run)))!}/>);
 expect(screen.getByText('Доступность инструментов')).toBeTruthy();
 fireEvent.click(screen.getByText('Доступность инструментов'));
 expect(screen.getByText(/Веб запрещён инструкцией пользователя в сообщении 1/)).toBeTruthy();
 expect(screen.getByText(/task_prohibition/)).toBeTruthy();
});
