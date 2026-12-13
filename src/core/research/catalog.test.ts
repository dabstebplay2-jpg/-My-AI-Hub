import {beforeEach,expect,it,vi} from 'vitest';
import {groundedCatalogAnswer,researchItems} from './catalog';
import {fallbackPlan} from './planner';
import {streamChat} from '../providers/openai-compatible';
import type {ResearchReport} from './types';
vi.mock('../providers/openai-compatible',async original=>({...await original<object>(),streamChat:vi.fn()}));
function fixture():ResearchReport{return {id:'1',mode:'deep',plan:{...fallbackPlan('Найди 15 популярных манхв на 3 ноября 2026 года'),requestedCount:15},sources:[{id:1,url:'https://example.org/manhwa',title:'Manhwa source',snippet:'',score:1,quality:'secondary',retrievedAt:'2026-11-03'}],documents:[{url:'https://example.org/manhwa',title:'Popular Korean manhwa',headings:['1. Solo Leveling','2. Tower of God','Frequently Asked Questions'],text:'1. Solo Leveling Solo Leveling is described by the source as the story of a hunter who grows stronger through a mysterious system. 2. Tower of God The source describes a young boy entering a mysterious tower to search for a girl he knows. Frequently Asked Questions Generic navigation content should never become a title.',sections:[{title:'1. Solo Leveling',text:'Solo Leveling is described by the source as the story of a hunter who grows stronger through a mysterious system.'},{title:'2. Tower of God',text:'The source describes a young boy entering a mysterious tower to search for a girl he knows.'},{title:'References',text:'This references section is generic navigation and must not become a book title.'}],tables:[],pages:1,retrievedAt:'2026-11-03',status:'read'}],evidence:[],images:[],videos:[],providers:[],steps:[],gaps:[],conflicts:[],requests:1,paidRequests:0,status:'partial',startedAt:'2026-11-03'};}
beforeEach(()=>vi.resetAllMocks());
it('only uses real numbered article sections and does not fabricate missing positions',async()=>{
  const report=fixture();expect(researchItems(report).map(item=>item.name)).toEqual(['Solo Leveling','Tower of God']);const answer=await groundedCatalogAnswer(report);expect(answer).toContain('Запрошено 15');expect(answer).toContain('**2 произведений**');expect(answer).not.toContain('Frequently Asked Questions');expect(answer).toContain('https://example.org/manhwa');
});
it('ignores an invented translation ID and unsupported new numbers and cannot replace titles or sources',async()=>{
  vi.mocked(streamChat).mockImplementation(async function*(){yield {type:'content',text:JSON.stringify({items:[{id:'item_0',translation:'В 2099 году герой получил 9000 уровней'},{id:'invented',translation:'Made up title'},{id:'item_1',translation:'Мальчик входит в таинственную башню в поисках знакомой девушки.'}]})};});
  const answer=await groundedCatalogAnswer(fixture(),{endpoint:'http://fixture',model:'fixture'});expect(answer).not.toContain('2099');expect(answer).not.toContain('Made up title');expect(answer).toContain('**Solo Leveling**');expect(answer).toContain('Мальчик входит');
});
it('reports no extracted positions rather than delegating an unsupported ranking to freeform generation',async()=>{
  const report=fixture();report.documents=[];expect(await groundedCatalogAnswer(report)).toContain('недостаточно');expect(streamChat).not.toHaveBeenCalled();
});
