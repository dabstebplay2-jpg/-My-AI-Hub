// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MessageBubble} from './MessageBubble';
import {assembleResponse} from '../core/response-document';
import {ResponseDocumentBlock} from './ResponseDocumentView';
vi.mock('../core/native',()=>({safeWebUrl:(s:string)=>/^https?:/.test(s)?s:null,openWebUrl:vi.fn(),saveTextFile:vi.fn()}));
afterEach(cleanup);
const content='До\n\n```dabsteb-response\n'+JSON.stringify({schemaVersion:1,blocks:[{id:'t',type:'table',columns:['Параметр','Значение'],rows:[['Бюджет',65000],['Остаток',20000]],caption:'Данные пользователя'}]})+'\n```\n\nПосле';
it('renders a real ordered table inside an assistant response with exact values and working copy',async()=>{const user=userEvent.setup();render(<MessageBubble role="assistant" content={content}/>);expect(screen.getByText('65000')).toBeTruthy();expect(screen.getByText('20000')).toBeTruthy();expect(screen.getByText('До').compareDocumentPosition(screen.getByRole('table'))&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();await user.click(screen.getByRole('button',{name:'Копировать таблицу'}));expect(await navigator.clipboard.readText()).toContain('Остаток\t20000');});
it('keeps completed Markdown DOM nodes while streaming a later section',()=>{const view=render(<MessageBubble role="assistant" content={'# A\n\nПервый факт\n\n# B\n\nХвост'}/>);const first=screen.getByText('Первый факт');view.rerender(<MessageBubble role="assistant" content={'# A\n\nПервый факт\n\n# B\n\nХвост растёт'}/>);expect(screen.getByText('Первый факт')).toBe(first);});
it('blocks unregistered model image URLs even without research',()=>{const view=render(<MessageBubble role="assistant" content="![fake](https://example.org/tracker.png)"/>);expect(view.container.querySelector('img[src="https://example.org/tracker.png"]')).toBeNull();expect(screen.getByText(/не подтверждено реестром/)).toBeTruthy();});
it('shows numeric citations with a source name and retains the destination',()=>{render(<MessageBubble role="assistant" content="Факт [1](https://example.org/docs)" sources={[{title:'Документация',url:'https://example.org/docs',snippet:''}]}/>);expect(screen.getByRole('link',{name:'example.org'}).getAttribute('href')).toBe('https://example.org/docs');});
it.each(['line','bar','pie'] as const)('renders %s with accurate values, labels and an accessible data table',kind=>{const raw={schemaVersion:1,blocks:[{id:'c',type:'chart',kind,title:'Расходы',unit:'₽',points:[{label:'Жильё',value:24000},{label:'Продукты',value:12000}],sourceIds:[]}]};const block=assembleResponse('```dabsteb-response\n'+JSON.stringify(raw)+'\n```').blocks[0];render(<ResponseDocumentBlock block={block} assets={[]} markdown={s=>s} interactive={()=>null}/>);expect(screen.getByRole('img',{name:'Расходы'})).toBeTruthy();expect(screen.getByRole('table').textContent).toContain('Жильё24000');});
