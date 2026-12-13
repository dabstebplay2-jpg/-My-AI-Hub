import {expect,it} from 'vitest';
import {groundedFactsAnswer} from './facts';
import {fallbackPlan} from './planner';
import type {ResearchReport} from './types';
function fixture():ResearchReport{return {id:'facts',mode:'smart',plan:fallbackPlan('Флинс Genshin Impact'),sources:[{id:1,title:'Official trailer title',url:'https://genshin.hoyoverse.com/en/news/1',snippet:'Flins official character trailer',score:4,quality:'primary',readStatus:'unavailable',retrievedAt:'2026-11-03'},{id:2,title:'Community wiki',url:'https://genshin-impact.fandom.com/wiki/Flins',snippet:'Community summary of Flins',score:1,quality:'secondary',readStatus:'snippet',retrievedAt:'2026-11-03'}],documents:[],evidence:[],images:[],videos:[],gaps:['Страницы требуют JavaScript'],conflicts:[],providers:[],steps:[],status:'partial',startedAt:'2026-11-03',requests:1,paidRequests:0};}
it('never promotes an unread snippet or a community wiki into officially confirmed facts',()=>{
  const answer=groundedFactsAnswer(fixture())!;expect(answer).toContain('Полный текст страниц получить не удалось');expect(answer).toContain('официальность не подтверждена');expect(answer).not.toContain('Озвучка в русском языке');expect(answer).not.toContain('Подтверждённое (официальные источники)');
});
it('uses only literal retrieved evidence when article text is available',()=>{
  const report=fixture();report.sources[0].readStatus='read';report.evidence=[{id:'fact1',sourceId:1,url:report.sources[0].url,text:'Flins appears in the official trailer described by this source.',kind:'excerpt',numbers:[]}];
  const answer=groundedFactsAnswer(report)!;expect(answer).toContain(report.evidence[0].text);expect(answer).toContain('[1](https://genshin.hoyoverse.com/en/news/1)');expect(answer).not.toContain('Сатору');
});
