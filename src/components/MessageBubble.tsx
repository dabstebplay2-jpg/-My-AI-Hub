import { memo,useMemo,useState } from 'react';
import { Check, Code2, Copy, Edit2, FileText, GitBranch, RotateCcw, Sparkles, X } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { motion } from 'framer-motion';
import type { Attachment } from '../core/providers/openai-compatible';
import type { ActivityStep, Source } from '../core/types';
import { openWebUrl, safeWebUrl } from '../core/native';
import { SearchSources } from './SearchSources';
import {ResearchFrame,SafeMedia} from './research/ResearchPanel';
import type {ResearchReport} from '../core/research/types';
import {extractUIBlocks,type UIValues} from '../core/dynamic-ui';
import {DynamicUI} from './DynamicUI';
import {Daba} from './Brand';
import {ResponseAsset} from './ResponseAsset';
import {responseAssets,imageData,type ResponseAsset as Asset} from '../core/response-assets';
import {ProgressiveAnswer} from './ProgressiveAnswer';
import {assembleResponse} from '../core/response-document';
import {StableResponseBlock} from './ResponseDocumentView';
import type {AnswerProgress} from '../core/answer-progress';
import {canonicalPublic} from '../core/research/ranking';
import {remarkNonemptyLists} from '../core/response-markdown';

interface Props {
  providedData?:string[]|(()=>string[]);
  assets?:Asset[];
  answerProgress?:AnswerProgress;
  messageIndex?:number;dynamicValues?:Record<string,UIValues>;onDynamicChange?:(id:string,values:UIValues)=>void;dynamicEnabled?:boolean;
  workStatus?:React.ReactNode;
  role: 'user' | 'assistant'; content: string; reasoning?: string; isThinking?: boolean; isViewingImage?: boolean;
  attachments?: Attachment[]; sources?: Source[]; steps?: ActivityStep[]; onRegenerate?: () => void; onEdit?: () => void;
  onFork?: () => void; onArtifact?: () => void; modelLabel?: string;
  onNavigateChat?:(id:string)=>void;
  commandApproval?:React.ReactNode;
  terminalOutput?:string;
  research?:ResearchReport;onRepeatSearch?:()=>void;
}

export const MessageBubble=memo(function MessageBubble({ providedData,assets=[],role, content, isThinking, isViewingImage, attachments = [], sources = [], onRegenerate, onEdit, onFork, onArtifact, modelLabel,onNavigateChat,research,onRepeatSearch,workStatus,messageIndex=0,dynamicValues,onDynamicChange,dynamicEnabled=true,answerProgress }: Props) {
  const document=useMemo(()=>role==='assistant'?assembleResponse(content,assets,research?.sources.map(s=>s.url)||[],messageIndex,providedData&&content.includes('dabsteb-response')?{provided:typeof providedData==='function'?providedData():providedData,evidence:research?.evidence||[]}:undefined):{schemaVersion:1 as const,blocks:[{id:'user',type:'markdown' as const,text:content}]},[content,assets,research,messageIndex,role,providedData]);
  const responseContext=JSON.stringify([role,sources,research?.sources.map(s=>[s.url,s.title,s.readStatus]),research?.images.map(i=>i.sourceUrl),research?.videos.map(v=>v.url),dynamicEnabled,dynamicValues]);
  const [preview, setPreview] = useState<Attachment | null>(null);
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [legacySourcesOpen,setLegacySourcesOpen]=useState(false);
  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); setCopiedText(text); setTimeout(() => setCopiedText(null), 1800); }
    catch { setError('Не удалось скопировать текст.'); }
  }
  const markdown=(text:string,key:string)=>(<ReactMarkdown urlTransform={url=>url.startsWith('asset:')&&assets.some(asset=>asset.id===url.slice(6))?url:imageData(url)?url:safeWebUrl(url)|| (url.startsWith('#chat-')?url:'')} key={key} remarkPlugins={[remarkGfm,remarkMath,remarkNonemptyLists]} rehypePlugins={[[rehypeHighlight, { detect: false }],[rehypeKatex,{trust:false,strict:'ignore',maxExpand:500}]]} components={{
        a: ({ href, children }) => {
          if(href?.startsWith('asset:'))return <ResponseAsset asset={assets.find(asset=>asset.id===href.slice(6))}/>;
          if(href?.startsWith('#chat-')&&onNavigateChat)return <a href={href} onClick={event=>{event.preventDefault();onNavigateChat(href.slice(6));}}>{children}</a>;
          const url = href ? safeWebUrl(href) : null;
          if(research&&url&&!research.sources.some(source=>canonicalPublic(source.url)===canonicalPublic(url))&&!research.images.some(image=>canonicalPublic(image.sourceUrl)===canonicalPublic(url))&&!research.videos.some(video=>canonicalPublic(video.url)===canonicalPublic(url)))return <span title="Ссылка не подтверждена найденными источниками">{children}</span>;
          const source=url?[...(research?.sources||[]),...sources].find(s=>canonicalPublic(s.url)===canonicalPublic(url)):undefined;
          const numeric=typeof children==='string'&&/^\d+$/.test(children);
          if(role==='assistant'&&numeric&&!source)return <span title="Нет соответствующего источника в материалах ответа">[источник не установлен]</span>;
          return url ? <a className={numeric&&source?'response-citation':undefined} title={source?.title} href={url} target="_blank" rel="noopener noreferrer" onClick={event => { event.preventDefault(); void openWebUrl(url).catch(() => setError('Не удалось открыть ссылку.')); }}>{numeric&&source?new URL(url).hostname.replace(/^www\./,''):children}</a> : <span>{children}</span>;
        },
        img:({src,alt})=>{
          if(src?.startsWith('asset:'))return <ResponseAsset asset={assets.find(asset=>asset.id===src.slice(6)&&asset.kind==='image')} label={alt}/>;
          if(src&&imageData(src))return role==='user'||assets.some(a=>a.dataUrl===src)?<ResponseAsset asset={{id:'inline',name:alt||'Изображение',kind:'image',origin:'attachment',dataUrl:src}}/>:<span>Изображение не подтверждено реестром материалов.</span>;
          const found=assets.find(asset=>asset.url===src&&asset.kind==='image');
          if(found)return <ResponseAsset asset={found} label={alt}/>;
          return role==='user'&&src&&!research?<ResponseAsset asset={{id:'public',name:alt||'Изображение',kind:'image',origin:'web',url:src}}/>:<span>Изображение не подтверждено реестром материалов.</span>;
        },
        pre: ({ children,node }) => {
          return <div className="code-block"><pre>{children}</pre><button className="code-copy" title="Копировать код" onClick={event => { const code = event.currentTarget.parentElement?.querySelector('code')?.textContent; if (code) void copy(code); }}><Copy size={13}/></button></div>;
        },
        table:({children})=><div className="response-table-scroll" role="region" aria-label="Таблица" tabIndex={0}><table>{children}</table><button className="text-btn" onClick={event=>{const table=event.currentTarget.parentElement?.querySelector('table');if(table)void copy(Array.from(table.rows).map(r=>Array.from(r.cells).map(c=>c.textContent?.replace(/[\t\r\n]/g,' ')||'').join('\t')).join('\n'));}}>Копировать таблицу</button></div>,
      }}>{text}</ReactMarkdown>);
  return <motion.article initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18 }} className={`message-row ${role}`}>
    <div className={`avatar ${role}`} aria-label={role === 'assistant' ? 'DabsteB (DB AI)' : 'Вы'}>{role === 'assistant' ? <Daba/> : 'Вы'}</div>
    <div className="message-content-wrapper">
      {attachments.length > 0 && <div className="message-attachments-grid">{attachments.map((attachment, index) => <button className="message-attachment-card" key={`${attachment.name}-${index}`} onClick={() => setPreview(attachment)} title={`Просмотр: ${attachment.name}`}>
        {attachment.dataUrl ? <img className="attachment-thumbnail" src={attachment.dataUrl} alt={attachment.name}/> : <span className="attachment-file-icon"><FileText size={18}/>{attachment.name}</span>}
      </button>)}</div>}
      {!content&&workStatus}
      {!content&&role==='assistant'&&answerProgress&&<ProgressiveAnswer progress={answerProgress} report={research} hasAnswer={false}/>}
      {!workStatus&&(isThinking||isViewingImage)&&<div className="response-status" role="status">{isViewingImage?'Анализирую изображение…':'Готовлю ответ…'}</div>}
      <ResearchFrame report={research} onRetry={onRepeatSearch} onRegenerate={onRegenerate} answer={content}><div className="message-text">{content ? document.blocks.map(block=><StableResponseBlock key={block.id} block={block} assets={assets} contextKey={responseContext} markdown={markdown} interactive={item=>dynamicEnabled&&onDynamicChange?<DynamicUI assets={assets} document={item.block.document} values={dynamicValues?.[item.block.id]} onChange={values=>onDynamicChange(item.block.id,values)}/>:markdown(item.block.source,item.id)}/>) : answerProgress?.intro||answerProgress?.draft||answerProgress?.sections.length?null:<span className="typing-dots" aria-label="Ожидание ответа">···</span>}</div></ResearchFrame>
      {content&&workStatus}
      {content&&role==='assistant'&&answerProgress&&<ProgressiveAnswer progress={answerProgress} report={research} hasAnswer={true}/>}
      {!research&&sources.length>0&&<details className="answer-disclosure" onToggle={event=>setLegacySourcesOpen(event.currentTarget.open)}><summary>Источники · {sources.length}</summary>{legacySourcesOpen&&<SearchSources sources={sources}/>}</details>}
      {role==='assistant'&&assets.some(asset=>asset.origin==='created')&&<div className="created-files">{assets.filter(asset=>asset.origin==='created').map(asset=><ResponseAsset key={asset.id} asset={asset}/>)}</div>}
      {content && <div className={`message-actions ${role}`}>
        <button title="Копировать" aria-label="Копировать сообщение" onClick={() => void copy(content)}>{copiedText === content ? <Check size={15}/> : <Copy size={15}/>}</button>
        {onRegenerate && <button title="Перегенерировать" aria-label="Перегенерировать ответ" onClick={onRegenerate}><RotateCcw size={15}/></button>}
        {onEdit && <button title="Редактировать" aria-label="Редактировать сообщение" onClick={onEdit}><Edit2 size={15}/></button>}
        {onFork && <button title="Продолжить в новой ветке" aria-label="Создать ветку диалога" onClick={onFork}><GitBranch size={15}/></button>}
        {onArtifact && <button title="Открыть в артефактах" aria-label="Открыть ответ в артефактах" onClick={onArtifact}><Code2 size={15}/></button>}
        {modelLabel && <span className="message-model">{modelLabel}</span>}
      </div>}
      {error && <div role="alert" className="inline-error">{error}</div>}
    </div>
    {preview && <div className="modal-overlay" onClick={() => setPreview(null)}><div role="dialog" aria-modal="true" aria-label={preview.name} className="modal-content file-preview" onClick={event => event.stopPropagation()}>
      <div className="preview-header"><h3>{preview.name}</h3><button className="icon-btn" aria-label="Закрыть просмотр" onClick={() => setPreview(null)}><X size={18}/></button></div>
      {preview.dataUrl ? <img src={preview.dataUrl} alt={preview.name}/> : <pre>{preview.text || 'Файл пуст.'}</pre>}
    </div></div>}
  </motion.article>;
});
