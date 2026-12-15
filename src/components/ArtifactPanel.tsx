import { useEffect, useState } from 'react';
import { Copy, Download, RotateCcw, X } from 'lucide-react';
import { motion } from 'framer-motion';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import { errorMessage } from '../core/types';
import { openWebUrl, safeWebUrl, saveTextFile } from '../core/native';
import { htmlPreview, type Artifact } from '../core/artifacts';
import {usePanelResize} from './usePanelResize';
import {parseUIJSON,type UIDocument,type UIValues} from '../core/dynamic-ui';
import {DynamicUI} from './DynamicUI';

interface Props {
  versions?:Record<string,{content:string;timestamp:number}[]>;
  uiValues?:Record<string,UIValues>;onUIChange?:(id:string,values:UIValues)=>void;
  artifacts: Artifact[]; fallback: string; preferredId: string | null;
  onEdit: (id: string, content: string | null) => void; onClose: () => void;
}
export function ArtifactPanel({ artifacts, fallback, preferredId, onEdit, onClose,versions={},uiValues,onUIChange }: Props) {
  const [selected, setSelected] = useState(preferredId || '');
  const [mode, setMode] = useState<'preview' | 'source' | 'edit'>('preview');
  const [error, setError] = useState('');
  const [drafts,setDrafts]=useState<Record<string,string>>({});
  const {width,handle}=usePanelResize('dabsteb-artifact-width',520);
  useEffect(() => { if (preferredId) { setSelected(preferredId); setMode('preview'); } }, [preferredId]);
  const artifact = artifacts.find(artifact => artifact.id === selected) || artifacts[artifacts.length - 1];
  const binary=artifact?.binary;
  const content = mode==='edit'&&artifact?drafts[artifact.id]??artifact.content:artifact?.content ?? fallback;
  const unsaved=artifact&&content!==artifact.content;
  function commit(value:string|null) {
    if(!artifact)return;
    onEdit(artifact.id,value);
    setDrafts(previous=>{
      const next={...previous};
      delete next[artifact.id];
      return next;
    });
    setMode('preview');
  }
  const save=()=>commit(content);
  let ui:UIDocument|null=null;
  if(artifact?.language==='dabsteb-ui')try{ui=parseUIJSON(content);}catch{/* Show the original source when validation fails. */}
  const html = artifact?.language === 'html';
  const markdown = !artifact || ['markdown', 'md'].includes(artifact.language);
  return <motion.aside style={{width}} aria-label="Артефакты" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: .15 }} className="artifact-panel">
    <div className="panel-resizer" {...handle}/>
    <div className="artifact-header"><strong>Артефакты</strong><div className="artifact-actions">
      {binary===undefined&&<button aria-label="Копировать артефакт" title="Копировать" onClick={() => { void navigator.clipboard.writeText(content).catch(error => setError(errorMessage(error))); }}><Copy size={16}/></button>}
      <button aria-label="Сохранить артефакт" title="Сохранить файл" onClick={() => {
        void Promise.resolve().then(()=>saveTextFile(binary===undefined?content:Uint8Array.from(atob(binary),char=>char.charCodeAt(0)), artifact?.name || 'answer.md')).catch(error => setError(errorMessage(error)));
      }}><Download size={16}/></button>
      <button aria-label="Закрыть артефакты" title="Закрыть" onClick={onClose}><X size={18}/></button>
    </div></div>
    {artifacts.length > 0 && <select className="artifact-selector" aria-label="Выбрать артефакт" value={artifact?.id || ''} onChange={event => { setSelected(event.target.value); setMode('preview'); }}>{artifacts.map(item => <option value={item.id} key={item.id}>Ответ {item.messageIndex + 1} · {item.name}</option>)}</select>}
    {binary===undefined&&<div className="tab-bar"><button className={mode === 'preview' ? 'selected' : ''} onClick={() => setMode('preview')}>Просмотр</button><button className={mode === 'source' ? 'selected' : ''} onClick={() => setMode('source')}>Исходник</button>{artifact && <button className={mode === 'edit' ? 'selected' : ''} onClick={() => setMode('edit')}>Редактор</button>}
      {artifact && <button className="artifact-reset" title="Вернуть исходный ответ" onClick={() => commit(null)}><RotateCcw size={13}/></button>}
    </div>}
    {artifact&&versions[artifact.id]?.length>0&&<div className="artifact-history"><select aria-label="История изменений артефакта" value="" onChange={event=>{const version=versions[artifact.id][Number(event.target.value)];if(version)commit(version.content);}}><option value="" disabled>Восстановить сохранённую версию…</option>{versions[artifact.id].map((version,i)=><option key={i} value={i}>{new Date(version.timestamp).toLocaleString('ru-RU')} · версия {i+1}</option>)}</select></div>}
    {error && <div className="inline-error" role="alert">{error}</div>}
    {binary!==undefined?<div className="artifact-body"><p>{artifact!.name}</p><p>Файл создан Python. Его можно сохранить на диск.</p></div>
      : mode === 'edit' && artifact ? <><textarea className="artifact-editor" aria-label="Редактор артефакта" spellCheck={false} value={content} onChange={event => setDrafts(previous=>({...previous,[artifact.id]:event.target.value}))} onKeyDown={event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();save();}}}/><div className="artifact-save-bar"><button className="btn-primary" onClick={save}>Сохранить изменения</button><span>{unsaved?'Есть несохранённые изменения':'Все изменения сохранены'} · Ctrl S</span></div></>
      : ui&&mode==='preview'&&onUIChange?<div className="artifact-body"><DynamicUI document={ui} values={uiValues?.[artifact!.uiId||'']} onChange={values=>onUIChange(artifact!.uiId!,values)}/></div>
      : html && mode === 'preview' ? <><div className="artifact-note">HTML-просмотр · JavaScript и сетевые запросы отключены</div><iframe title="Предпросмотр HTML" className="artifact-html" sandbox="" referrerPolicy="no-referrer" srcDoc={htmlPreview(content)}/></>
      : <div className="artifact-body">{mode === 'source' || !markdown ? <pre><code>{content}</code></pre> : <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]} components={{ a: ({ href, children }) => {
        const url = href ? safeWebUrl(href) : null;
        return url ? <a href={url} onClick={event => { event.preventDefault(); void openWebUrl(url).catch(error => setError(errorMessage(error))); }}>{children}</a> : <span>{children}</span>;
      } }}>{content || 'Откройте артефакт из ответа модели.'}</ReactMarkdown>}</div>}
  </motion.aside>;
}
