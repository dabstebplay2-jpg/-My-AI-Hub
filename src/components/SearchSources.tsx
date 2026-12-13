import { useState } from 'react';
import { ExternalLink, Globe } from 'lucide-react';
import { openWebUrl, safeWebUrl } from '../core/native';
import type { Source } from '../core/types';
import { isSafeSource } from '../core/search-policy';
import {SafeMedia} from './research/PublicImage';
import type {ResearchSource} from '../core/research/types';
export type { Source } from '../core/types';

export function SearchSources({ sources }: { sources: Source[] }) {
  const [error, setError] = useState('');
  const [expanded,setExpanded]=useState(false);
  const visibleSources = sources.filter(isSafeSource);
  if (!visibleSources.length) return null;
  return <section className="sources-container" aria-label="Источники ответа">
    <div className="sources-label">Источники · {visibleSources.length}</div>
    <div className="sources-scroll">{(expanded?visibleSources:visibleSources.slice(0,4)).map((source, index) => {
      const url = safeWebUrl(source.url);
      const status=(source as Partial<ResearchSource>).readStatus;
      let domain = 'Некорректная ссылка';
      try { if (url) domain = new URL(url).hostname.replace(/^www\./, ''); } catch { /* Invalid links remain inert. */ }
      return <a key={`${source.url}-${index}`} href={url || undefined} target="_blank" rel="noopener noreferrer"
        aria-disabled={!url} className={`source-card ${url ? '' : 'invalid-source'}`} onClick={event => {
          event.preventDefault();
          if (url) void openWebUrl(url).catch(() => setError('Не удалось открыть источник в браузере.'));
        }}>
        <div className="source-top">{url?<span className="source-favicon"><SafeMedia url={source.favicon||new URL(url).origin+'/favicon.ico'} title={domain}/></span>:<Globe size={13}/>}<span className="source-domain">{domain}</span>{url && <ExternalLink size={12}/>}</div>
        <div className="source-title">{index + 1}. {source.title || domain}</div><div className="source-snippet">{source.snippet}</div>
        {status&&<span className="source-reading-status">{status==='read'?'Страница прочитана':status==='unavailable'?'Страница недоступна':'Найдено · только выдержка поиска'}</span>}
        {source.publishedAt&&<div className="source-date">{source.publishedAt.slice(0,10)}</div>}
      </a>;
    })}</div>
    {visibleSources.length>4&&<button className="text-btn" onClick={()=>setExpanded(value=>!value)}>{expanded?'Свернуть':`Показать ещё ${visibleSources.length-4}`}</button>}
    {error && <div role="alert" className="inline-error">{error}</div>}
  </section>;
}
