// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen,waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {ResearchPanel,ResearchMedia} from './ResearchPanel';
import {chartTables} from './EvidenceCharts';
import {fallbackPlan} from '../../core/research/planner';
import type {ResearchReport,MediaItem} from '../../core/research/types';
import {publicImage} from '../../core/research/public-network';
import {openWebUrl,saveTextFile} from '../../core/native';
vi.mock('../../core/research/public-network',async original=>({...await original<object>(),publicImage:vi.fn()}));
vi.mock('../../core/native',async original=>({...await original<object>(),openWebUrl:vi.fn(),saveTextFile:vi.fn()}));
const image:MediaItem={id:'image',kind:'image',title:'Actual manhwa cover',url:'https://images.example.org/cover.jpg',sourceUrl:'https://example.org/manhwa',thumbnail:'https://images.example.org/thumb.jpg',author:'Publisher',provider:'searxng'};
const video:MediaItem={id:'video',kind:'video',title:'Flins official trailer',url:'https://www.youtube.com/watch?v=ABcdEF12345',sourceUrl:'https://www.youtube.com/watch?v=ABcdEF12345',thumbnail:'https://images.example.org/video.jpg',provider:'searxng',author:'Genshin Impact',duration:'02:15'};
function fixture():ResearchReport{return {id:'report',mode:'deep',plan:fallbackPlan('Популярные манхвы 2026'),sources:[{id:1,title:'Actual manhwa source',url:'https://example.org/manhwa',snippet:'Actual relevant data',publishedAt:'2026-11-02',retrievedAt:'2026-11-03',score:5,quality:'primary',readStatus:'read'}],documents:[],evidence:[],images:[image],videos:[video],gaps:[],conflicts:[],providers:[],steps:[{id:'step',phase:'reading',text:'Read actual source',completed:1,total:1,time:'2026-11-03'}],status:'complete',startedAt:'2026-11-03',finishedAt:'2026-11-03',requests:3,paidRequests:0};}
beforeEach(()=>{vi.resetAllMocks();vi.mocked(publicImage).mockResolvedValue('data:image/png;base64,iVBORw0KGgo=');vi.mocked(openWebUrl).mockResolvedValue();vi.mocked(saveTextFile).mockResolvedValue();});
afterEach(cleanup);
it('keeps the answer visible and lazily discloses sources and materials',async()=>{
  const user=userEvent.setup();render(<ResearchPanel report={fixture()}><p>Evidence-based answer</p></ResearchPanel>);
  expect(screen.getByText('Evidence-based answer')).toBeTruthy();expect(publicImage).not.toHaveBeenCalled();expect(screen.queryByRole('tab')).toBeNull();expect(screen.queryByText('Actual manhwa source')).toBeNull();await user.click(screen.getByRole('button',{name:/Источники/}));expect(screen.getByText('Evidence-based answer')).toBeTruthy();expect(screen.getByText('2026-11-02')).toBeTruthy();
  await user.click(screen.getByRole('button',{name:/Материалы/}));expect(screen.getByText('Flins official trailer')).toBeTruthy();expect(screen.getByText('Официальность не подтверждена')).toBeTruthy();
  await user.click(screen.getByRole('button',{name:'Смотреть'}));expect(screen.getByTitle('Flins official trailer').getAttribute('src')).toBe('https://www.youtube-nocookie.com/embed/ABcdEF12345');
});
it('loads a cover safely, enlarges it and opens only the original source',async()=>{
  const user=userEvent.setup();render(<ResearchMedia items={[image]}/>);await user.click(await screen.findByAltText(image.title));expect(await screen.findByRole('dialog',{name:image.title})).toBeTruthy();
  await user.click(screen.getByRole('button',{name:'Открыть источник'}));expect(openWebUrl).toHaveBeenCalledWith(image.sourceUrl);
});
it('shows a clear unavailable-preview state instead of a broken or substituted image',async()=>{
  vi.mocked(publicImage).mockRejectedValue(new Error('Invalid MIME'));render(<ResearchMedia items={[image]}/>);expect(await screen.findByLabelText('Превью недоступно')).toBeTruthy();expect(screen.queryByRole('img')).toBeNull();expect(screen.getByText('Лицензия: не указана источником')).toBeTruthy();
});
it('keeps an honest empty multimedia state and saves answer/source materials',async()=>{
  const report=fixture();report.images=[];report.videos=[];const user=userEvent.setup();render(<ResearchPanel report={report} answer="Actual answer"><p>Actual answer</p></ResearchPanel>);
  await user.click(screen.getByRole('button',{name:/Материалы/}));expect(screen.getByText(/изображения не найдены/)).toBeTruthy();await user.click(screen.getByText(/Поиск завершён/));await user.click(screen.getByRole('button',{name:'Сохранить материалы'}));await waitFor(()=>expect(saveTextFile).toHaveBeenCalled());expect(vi.mocked(saveTextFile).mock.calls[0][0]).toContain('Actual answer');expect(vi.mocked(saveTextFile).mock.calls[0][0]).toContain('https://example.org/manhwa');
});
it('only constructs charts from comparable numerical table values with an attached source',()=>{
  const report=fixture();report.documents=[{url:'https://example.org/table',title:'Source table',text:'',headings:[],tables:['Tool | Context\nA | 8192\nB | 16384\nC | 32768'],retrievedAt:'2026-11-03',pages:1,status:'read'}];
  expect(chartTables(report)[0].points.map(point=>point.value)).toEqual([8192,16384,32768]);expect(chartTables(report)[0].url).toBe('https://example.org/table');report.documents[0].tables=['Tool | Notes\nA | fast\nB | nice\nC | unknown'];expect(chartTables(report)).toEqual([]);
  report.documents[0].tables=['Tool | Readers\nA | 1,234\nB | 2,567\nC | 3,890'];expect(chartTables(report)).toEqual([]);
});
it('only places an explicitly requested guide image inline when its source was read',async()=>{
  const report=fixture();report.plan.kind='guide';report.plan.images=true;
  const view=render(<ResearchPanel report={report}><p>Guide</p></ResearchPanel>);
  expect(publicImage).not.toHaveBeenCalled();
  report.documents=[{url:image.sourceUrl,title:'Read source',text:'Actual guide',headings:[],tables:[],retrievedAt:'2026-11-13',pages:1,status:'read'}];
  view.rerender(<ResearchPanel report={{...report}}><p>Guide</p></ResearchPanel>);
  expect(await screen.findByAltText(image.title)).toBeTruthy();expect(screen.getByRole('button',{name:/Материалы/}).getAttribute('aria-expanded')).toBe('false');
  view.rerender(<ResearchPanel report={{...report}} answer={'![existing]('+image.url+')'}><p>Inline picture already rendered by the answer</p></ResearchPanel>);
  expect(screen.queryByAltText(image.title)).toBeNull();
});
