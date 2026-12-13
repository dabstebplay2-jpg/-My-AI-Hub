import {useState,type ReactNode} from 'react';
import {ExternalLink,Globe,Image as ImageIcon,Play,Search,X,Download,RotateCcw} from 'lucide-react';
import type {MediaItem,ResearchReport} from '../../core/research/types';
import {publicUrl} from '../../core/research/public-network';
import {openWebUrl,saveTextFile} from '../../core/native';
import {SearchSources} from '../SearchSources';
import {ResponseAsset} from '../ResponseAsset';
import {responseAssets} from '../../core/response-assets';
import './research.css';

import {SafeMedia} from './PublicImage';
export {SafeMedia} from './PublicImage';
const attemptDetail=(item:string)=>item.replace(/^Попытка\s+\d+\s*:\s*/iu,'');

function embedUrl(value:string):string|null{
  try{const url=new URL(value);const host=url.hostname.replace(/^www\./,'');
    if(['youtube.com','youtube-nocookie.com','youtu.be'].includes(host)){const id=host==='youtu.be'?url.pathname.slice(1):url.searchParams.get('v')||url.pathname.split('/').at(-1);return id&&/^[\w-]{11}$/.test(id)?'https://www.youtube-nocookie.com/embed/'+id:null;}
    if(host==='vimeo.com'&&/^\/\d+$/.test(url.pathname))return 'https://player.vimeo.com/video/'+url.pathname.slice(1);
    if(host==='player.vimeo.com'&&/^\/video\/\d+$/.test(url.pathname))return 'https://player.vimeo.com'+url.pathname;
    const rutube=url.pathname.match(/^\/video\/([a-f\d]{32})\/?$/);if(host==='rutube.ru'&&rutube)return 'https://rutube.ru/play/embed/'+rutube[1];
  }catch{}return null;
}
export function ResearchMedia({items}:{items:MediaItem[]}){
  const [layout,setLayout]=useState<'grid'|'strip'>('grid');
  const [sort,setSort]=useState<'relevance'|'date'>('relevance');const [official,setOfficial]=useState(false);
  const [selected,setSelected]=useState<MediaItem|null>(null);const [playing,setPlaying]=useState('');const [error,setError]=useState('');
  const open=(url:string)=>{if(publicUrl(url))void openWebUrl(url).catch(()=>setError('Не удалось открыть исходную страницу.'));};
  const visible=items.filter(item=>!official||item.official===true);if(sort==='date')visible.sort((a,b)=>(Date.parse(b.publishedAt||'')||0)-(Date.parse(a.publishedAt||'')||0));
  return <><div className="research-media-controls"><button className="research-layout-button" onClick={()=>setLayout(layout==='grid'?'strip':'grid')}>{layout==='grid'?'Горизонтальная лента':'Сетка'}</button><select aria-label="Сортировка медиа" value={sort} onChange={event=>setSort(event.target.value as 'date'|'relevance')}><option value="relevance">По релевантности</option><option value="date">По дате</option></select>{items.some(item=>item.kind==='video')&&<label><input type="checkbox" checked={official} onChange={event=>setOfficial(event.target.checked)}/>Только подтверждённые официальные</label>}</div><div className={`research-media-grid ${layout==='strip'?'research-media-strip':''}`}>{visible.map(item=><article className="research-media-card" key={item.id}>
    {item.thumbnail?<SafeMedia url={item.thumbnail} title={item.title} onClick={()=>item.kind==='image'?setSelected(item):setPlaying(item.id)}/>:<div className="research-no-preview"><Globe size={25}/><span>Нет превью</span></div>}
    <strong>{item.title}</strong><small>{item.author||new URL(item.sourceUrl).hostname}{item.publishedAt?' · '+item.publishedAt.slice(0,10):''}{item.duration?' · '+item.duration:''}</small>
    {item.kind==='image'&&<small>Лицензия: {item.license||'не указана источником'}</small>}
    {item.kind==='video'&&<small>{item.official?'Опубликовано официальным источником':'Официальность не подтверждена'}</small>}
    {item.kind==='video'&&<button onClick={()=>setPlaying(item.id)}><Play size={13}/>Смотреть</button>}
    <button onClick={()=>open(item.kind==='video'?item.url:item.sourceUrl)}><ExternalLink size={13}/>{item.kind==='video'?'Открыть видео':'Исходная страница'}</button>
    {playing===item.id&&item.kind==='video'&&(embedUrl(item.url)?<iframe title={item.title} src={embedUrl(item.url)!} sandbox="allow-scripts allow-same-origin allow-presentation" allow="fullscreen; encrypted-media; picture-in-picture" allowFullScreen/>:<p>Встроенный просмотр недоступен. Откройте оригинал.</p>)}
  </article>)}</div>{error&&<p role="alert">{error}</p>}{selected&&<div className="modal-overlay" onClick={()=>setSelected(null)}><div className="research-lightbox" role="dialog" aria-modal="true" aria-label={selected.title} onClick={event=>event.stopPropagation()}><button className="icon-btn" aria-label="Закрыть изображение" onClick={()=>setSelected(null)}><X/></button><SafeMedia url={selected.url} title={selected.title}/><p>{selected.title}</p><button onClick={()=>open(selected.sourceUrl)}>Открыть источник</button></div></div>}</>;
}
export function ResearchFrame({report,children,onRetry,onRegenerate,answer}:{report?:ResearchReport;children:ReactNode;onRetry?:()=>void;onRegenerate?:()=>void;answer?:string}){return report?<ResearchPanel report={report} onRetry={onRetry} onRegenerate={onRegenerate} answer={answer}>{children}</ResearchPanel>:<>{children}</>;}
export function ResearchPanel({report,children,onRetry,onRegenerate,answer}:{report:ResearchReport;children:ReactNode;onRetry?:()=>void;onRegenerate?:()=>void;answer?:string}){
  const [sourcesOpen,setSourcesOpen]=useState(false);
  const [materialsOpen,setMaterialsOpen]=useState(false);
  const [error,setError]=useState('');
  const names={planning:'План исследования',searching:'Поиск источников',reading:'Чтение страниц',checking:'Сопоставление информации',answering:'Подготовка ответа'};
  const read=report.documents.filter(doc=>doc.status==='read').length;
  // A requested guide illustration comes from an actually read source. The
  // additional search feed remains closed and unrelated images stay out.
  const hasInlineImage=responseAssets([],report).some(asset=>asset.kind==='image'&&(answer?.includes('asset:'+asset.id)||!!asset.url&&answer?.includes(asset.url)));
  const illustration=!hasInlineImage&&report.plan.images&&report.plan.kind==='guide'?report.images.find(image=>image.url!==image.sourceUrl&&report.documents.some(doc=>doc.status==='read'&&doc.url===image.sourceUrl)):undefined;
  const status=!report.finishedAt?'Ищу информацию…':report.status==='cancelled'?'Поиск остановлен':report.status==='unavailable'?'Поиск недоступен':report.status==='partial'?'Поиск завершён частично':'Поиск завершён';
  const save=async()=>{try{const {researchContext}=await import('../../core/research/runtime');await saveTextFile('# '+report.plan.question+'\n\n'+(answer||'')+'\n\n## Материалы и источники\n'+researchContext(report)+'\n\n## Изображения\n'+report.images.map(item=>'- ['+item.title+']('+item.sourceUrl+')').join('\n')+'\n\n## Видео\n'+report.videos.map(item=>'- ['+item.title+']('+item.url+')').join('\n'),'DabsteB-research.md');}catch{setError('Не удалось сохранить исследование.');}};
  const generation=report.answerGeneration;
  return <div className="research-answer">
    {children}
    {generation?.status==='generating'&&generation.attempts>0&&<div className="answer-generation-alert" role="status"><strong>Исправляю ответ · попытка {Math.min(3,generation.attempts+1)} из 3</strong><span>{generation.error||'Предыдущая версия не прошла проверку; материалы и источники сохранены.'}</span></div>}
    {generation?.status==='error'&&<div className="answer-generation-alert error" role="status"><strong>Не удалось собрать связный ответ после {generation.attempts} {generation.attempts===1?'попытки':'попыток'}</strong><span>Найденные и прочитанные источники сохранены. Ниже в журнале показано, что сломалось при каждой попытке.</span>
      {!!generation.attemptErrors?.length&&<details open><summary>Ошибки генерации · {generation.attemptErrors.length}</summary><ol>{generation.attemptErrors.map((item,index)=><li key={index}><b>Попытка {index+1}:</b> {attemptDetail(item)}</li>)}</ol></details>}
      {!generation.attemptErrors?.length&&generation.error&&<span>{generation.error}</span>}
      {onRegenerate&&<button onClick={onRegenerate}><RotateCcw size={14}/>Сформировать ответ без нового поиска</button>}
    </div>}
    {generation?.status==='partial'&&generation.attemptErrors?.length?<div className="answer-generation-alert" role="status"><strong>Подготовил краткий ответ из материалов после {generation.attempts} неудачных попыток синтеза</strong><span>Ниже показана выжимка только из прочитанных страниц; актуальность и пробелы отмечены в самом ответе.</span><details open><summary>Что не прошло · {generation.attemptErrors.length} попытки</summary><ol>{generation.attemptErrors.map((item,index)=><li key={index}><b>Попытка {index+1}:</b> {attemptDetail(item)}</li>)}</ol></details>{onRegenerate&&<button onClick={onRegenerate}><RotateCcw size={14}/>Пересобрать без нового поиска</button>}</div>:null}
    {generation?.status==='complete'&&generation.attemptErrors?.length? <details className="answer-generation-recovered"><summary>Ответ удалось восстановить · {generation.attemptErrors.length} неудачных попыток</summary><ol>{generation.attemptErrors.map((item,index)=><li key={index}><b>Попытка {index+1}:</b> {attemptDetail(item)}</li>)}</ol></details>:null}
    <details className="search-process"><summary><Search size={14}/><span>{status} · {report.sources.length} источников · {read} прочитано{report.fromCache?' · из кеша':''}</span></summary>
      <div className="search-process-body"><p>{report.mode==='deep'?'Deep Research':report.mode==='fast'?'Fast':'Smart'} · {report.requests} запросов · {report.paidRequests} платных</p>
        <div className="research-query-chips">{report.plan.queries.map(query=><span key={query}>{query}</span>)}</div>
        <ol>{report.steps.slice(-60).map(step=><li key={step.id}><strong>{names[step.phase]}</strong> {step.text}{step.total?' ('+step.completed+'/'+step.total+')':''}</li>)}</ol>
        <div className="research-provider-states">{report.providers.map(provider=><span key={provider.provider}>{provider.provider}: {provider.status.replaceAll('_',' ')}{provider.message?' · '+provider.message:''}</span>)}</div>
        <div className="research-toolbar"><button onClick={()=>void save()}><Download size={14}/>Сохранить материалы</button>{onRegenerate&&report.finishedAt&&generation?.status!=='error'&&<button onClick={onRegenerate}><RotateCcw size={14}/>Сформировать ответ без нового поиска</button>}{onRetry&&<button onClick={onRetry}><RotateCcw size={14}/>Повторить поиск</button>}</div>
      </div>
    </details>
    {illustration&&<ResponseAsset asset={{id:illustration.id,name:illustration.title,kind:'image',origin:'web',url:illustration.url,sourceUrl:illustration.sourceUrl,caption:'Изображение из прочитанного источника · '+illustration.title}}/>}
    <div className="answer-resources"><button className={sourcesOpen?'active':''} aria-expanded={sourcesOpen} onClick={()=>setSourcesOpen(!sourcesOpen)}><Globe size={14}/>Источники · {report.sources.length}</button><button className={materialsOpen?'active':''} aria-expanded={materialsOpen} onClick={()=>setMaterialsOpen(!materialsOpen)}><ImageIcon size={14}/>Материалы · {report.images.length+report.videos.length}</button></div>
    {sourcesOpen&&<section className="answer-disclosure" aria-label="Источники исследования"><SearchSources sources={report.sources}/>{!report.sources.length&&<p>Релевантные источники не получены. Проверьте доступность поисковых сервисов.</p>}{report.conflicts.map((conflict,i)=><p className="source-conflict" key={i}><strong>Расхождение источников {conflict.sourceIds.join(', ')}:</strong> {conflict.left} / {conflict.right}</p>)}</section>}
    {materialsOpen&&<section className="answer-disclosure" aria-label="Материалы исследования">{report.images.length>0&&<ResearchMedia items={report.images}/>}<h4>Видео</h4>{report.videos.length?<ResearchMedia items={report.videos}/>:<p>Подходящие видео не найдены.</p>}{!report.images.length&&<p>Подтверждённые тематические изображения не найдены.</p>}</section>}
    {report.gaps.length>0&&<details className="research-limitations"><summary>Пробелы и ограничения · {report.gaps.length}</summary><ul>{report.gaps.map(gap=><li key={gap}>{gap}</li>)}</ul></details>}
    {error&&<p role="alert">{error}</p>}
  </div>;
}
