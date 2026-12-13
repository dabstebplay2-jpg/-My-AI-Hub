import {useEffect,useState} from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type {AnswerProgress} from '../core/answer-progress';
import type {ResearchReport} from '../core/research/types';
import {openWebUrl,safeWebUrl} from '../core/native';
import './progressive-answer.css';
export function ProgressiveAnswer({progress,report,hasAnswer}:{progress:AnswerProgress;report?:ResearchReport;hasAnswer:boolean}){
  const [open,setOpen]=useState(false);const [error,setError]=useState('');
  useEffect(()=>{if(progress.finalStarted)setOpen(false);},[progress.finalStarted]);
  const markdown=(text:string)=><ReactMarkdown remarkPlugins={[remarkGfm]} components={{a:({href,children})=>{
    const url=href?safeWebUrl(href):null;const known=url&&report?.sources.some(s=>s.url.replace(/\/$/,'')===url.replace(/\/$/,''));
    return known?<a href={url!} onClick={event=>{event.preventDefault();void openWebUrl(url!).catch(()=>setError('Не удалось открыть источник.'));}}>{children}</a>:<span>{children}</span>;
  },img:()=>null}}>{text}</ReactMarkdown>;
  return <div className="progressive-answer" aria-label="Ход формирования ответа">
    {!progress.completed&&progress.intro&&<p className="answer-intro">{progress.intro}</p>}
    {!progress.completed&&<p className="response-status" role="status">{progress.status}</p>}
    {progress.sections.length>0&&<details open={open} onToggle={e=>setOpen(e.currentTarget.open)}><summary>Промежуточные материалы · {progress.sections.length}</summary>
      {progress.sections.map(section=><section className="answer-observation" key={section.id}><strong>{section.title}</strong>{markdown(section.markdown)}{(section.revisions?.length||0)>0&&<details><summary>Уточнено после проверки источников</summary>{section.revisions!.map((r,i)=><div key={i}><small>{new Date(r.timestamp).toLocaleTimeString()}</small>{markdown(r.markdown)}</div>)}</details>}</section>)}
    </details>}
    {!!progress.draft&&!hasAnswer&&<section className="answer-draft"><small>Формируется ответ · выводы ещё проверяются</small>{markdown(progress.draft)}</section>}
    {progress.revised&&hasAnswer&&<small className="answer-revision">Выводы уточнены при проверке источников.</small>}
    {error&&<p role="alert">{error}</p>}
  </div>;
}
