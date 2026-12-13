import type {TaskIntent} from './intent';
import type {ResearchReport} from './research/types';
import {initialResponse} from './response-policy';
export interface AnswerSection {id:string;title:string;markdown:string;evidenceIds:string[];updatedAt:number;revisions?:{markdown:string;timestamp:number}[]}
export interface AnswerProgress {version:1;intro:string;status:string;sections:AnswerSection[];draft?:string;revised?:boolean;finalStarted:boolean;completed:boolean;updatedAt:number}
export function newAnswerProgress(intent:TaskIntent):AnswerProgress{return {version:1,intro:initialResponse(intent),status:'Задача начата',sections:[],finalStarted:false,completed:false,updatedAt:Date.now()};}
export function researchProgress(previous:AnswerProgress,report:ResearchReport):AnswerProgress{
  const sections=[...previous.sections];const latest=report.steps.at(-1);
  for(const claim of (report.claims||[]).filter(c=>c.status==='confirmed'||c.status==='conflicting')){
    const source=report.sources.find(s=>s.id===claim.sourceIds[0]);if(!source||!claim.statement)continue;
    const markdown=claim.status==='conflicting'?'Найдены противоречивые сведения. Предыдущее наблюдение требует уточнения.':`${claim.statement.slice(0,650)} [Источник ${source.id}](${source.url})`;
    const index=sections.findIndex(s=>s.id===claim.id);const old=sections[index];if(old?.markdown===markdown)continue;
    const next:AnswerSection={id:claim.id,title:claim.subject+' · '+claim.aspect,markdown,evidenceIds:claim.evidenceIds,updatedAt:Date.now(),revisions:old?[...(old.revisions||[]),{markdown:old.markdown,timestamp:old.updatedAt}].slice(-5):[]};
    if(index<0)sections.push(next);else sections[index]=next;
  }
  return {...previous,status:latest?.text||previous.status,sections:sections.slice(-24),updatedAt:Date.now()};
}
export function restoreAnswerProgress(value:unknown):AnswerProgress|undefined{
  if(!value||typeof value!=='object')return;const v=value as Partial<AnswerProgress>;if(v.version!==1||typeof v.intro!=='string'||!Array.isArray(v.sections))return;
  const clean=(s:unknown)=>typeof s==='string'?s.slice(0,6000):'';
  const sections=v.sections.filter(s=>s&&typeof s.id==='string'&&typeof s.markdown==='string').slice(-24).map(s=>({id:clean(s.id),title:clean(s.title),markdown:clean(s.markdown),evidenceIds:Array.isArray(s.evidenceIds)?s.evidenceIds.filter(id=>typeof id==='string').slice(0,30):[],updatedAt:Number(s.updatedAt)||0,revisions:Array.isArray(s.revisions)?s.revisions.slice(-5).map(r=>({markdown:clean(r.markdown),timestamp:Number(r.timestamp)||0})):[]}));
  return {version:1,intro:clean(v.intro),status:v.completed?clean(v.status):'Выполнение прервано; подтверждённые сведения сохранены',sections,draft:typeof v.draft==='string'?v.draft.slice(0,100000):undefined,revised:v.revised===true,finalStarted:v.finalStarted===true,completed:v.completed===true,updatedAt:Number(v.updatedAt)||0};
}
