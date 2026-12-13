import {expect,it} from 'vitest';
import {placeResearchMedia} from './response-media';
import {analyzeIntent} from '../intent';
import {fallbackPlan} from './planner';
import type {ResearchReport} from './types';
it('places only media linked to a read, identity-confirmed source and retains narrative order',()=>{
 const task=analyzeIntent('Расскажи о продукте Example');task.subject={name:'Example',aliases:['Example'],kind:'entity'};
 const report:ResearchReport={id:'r',mode:'smart',plan:{...fallbackPlan('Расскажи о продукте Example'),task},sources:[{id:1,title:'Example',url:'https://example.org',snippet:'',score:1,quality:'primary',retrievedAt:'2026-11-14',readStatus:'read',entityMatch:{status:'matched',reason:'verified'}}],images:[{id:'i',kind:'image',title:'Example',url:'https://example.org/image.png',sourceUrl:'https://example.org',provider:'fixture'}],videos:[],documents:[],evidence:[],steps:[],providers:[],gaps:[],conflicts:[],status:'partial',startedAt:'2026-11-14',requests:1,paidRequests:0};
 const text='Описание продукта.\n\n## Характеристики\n\nФакты.';const placed=placeResearchMedia(text,report);expect(placed.indexOf('asset:web-')).toBeGreaterThan(placed.indexOf('Описание'));expect(placed.indexOf('asset:web-')).toBeLessThan(placed.indexOf('## Характеристики'));expect(placeResearchMedia(placed,report)).toBe(placed);
 expect(placeResearchMedia(text,{...report,sources:report.sources.map(s=>({...s,readStatus:'snippet'}))})).toBe(text);expect(placeResearchMedia(text,{...report,images:report.images.map(i=>({...i,title:'Other product'}))})).toBe(text);
});
