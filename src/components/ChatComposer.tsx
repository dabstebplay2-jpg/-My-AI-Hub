import { useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowUp, FileText, Globe, Image as ImageIcon, Mic, MicOff, Plus, Square, X } from 'lucide-react';
import type { Attachment } from '../core/providers/openai-compatible';
import { chooseFiles, isTauri } from '../core/native';
import { errorMessage } from '../core/types';
import { CODING_COMMANDS, expandCodingCommand } from '../core/coding';
import { normalizeSearchMode, type SearchMode } from '../core/auto-route';
import type {ResearchMode} from '../core/research/types';

export interface ComposerDraft { index?: number; text: string; attachments: Attachment[]; search: boolean | SearchMode }
interface Recognition {
  continuous: boolean; interimResults: boolean; lang: string;
  start: () => void; stop: () => void; abort: () => void;
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
}
interface Props {
  fileDestination?:string;externalFiles?:number;
  consentScope?:object; hasDraft?:React.RefObject<boolean>;
  researchMode?:ResearchMode;onResearchMode?:(mode:ResearchMode)=>void;
  controls?: React.ReactNode; accessControl?:React.ReactNode;
  onMemory?:()=>void;
  onMode?: (mode:string)=>void;
  tools?: {id:string;name:string;enabled:boolean}[];
  onSend: (text: string, attachments: Attachment[], search: SearchMode,externalConsent?:boolean) => boolean | Promise<boolean>;
  isStreaming: boolean; onStop: () => void; draft: ComposerDraft | null; onCancelEdit: () => void;
}

export function ChatComposer({ onSend, isStreaming, onStop, draft, onCancelEdit,controls,accessControl,onMemory,onMode,tools=[],researchMode='smart',onResearchMode,fileDestination,externalFiles=0,consentScope,hasDraft }: Props) {
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [menu, setMenu] = useState(false);
  const [listening, setListening] = useState(false);
  const [search, setSearch] = useState<SearchMode>('auto');
  const [error, setError] = useState('');
  const [voiceSupported, setVoiceSupported] = useState(false);
  const [loading, setLoading] = useState(false);
  const [consent,setConsent]=useState(false);
  const externalCount=fileDestination?externalFiles+attachments.length:0;
  useEffect(()=>setConsent(false),[fileDestination,externalCount,attachments,consentScope]);
  useEffect(()=>{
    if(hasDraft)hasDraft.current=!!(draft||text||attachments.length||loading||listening);
  },[hasDraft,draft,text,attachments,loading,listening]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const menuRef=useRef<HTMLDivElement>(null);
  const recognition = useRef<Recognition | null>(null);

  useEffect(()=>{const outside=(event:PointerEvent)=>{if(event.target instanceof Node&&!menuRef.current?.contains(event.target))setMenu(false);};const escape=(event:KeyboardEvent)=>{if(event.key==='Escape')setMenu(false);};document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};},[]);
  useEffect(() => {
    setText(draft?.text || ''); setAttachments(draft?.attachments || []); setSearch(normalizeSearchMode(draft?.search));
    if (draft) textareaRef.current?.focus();
  }, [draft]);
  useEffect(() => {
    const el = textareaRef.current;
    if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 200)}px`; }
  }, [text]);
  useEffect(() => {
    const speechWindow = window as Window & { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
    const Constructor = speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition;
    if (!Constructor) return;
    const instance = new Constructor();
    recognition.current = instance;
    setVoiceSupported(true);
    instance.continuous = true; instance.interimResults = true; instance.lang = 'ru-RU';
    instance.onresult = event => {
      let transcript = '';
      for (let i = event.resultIndex; i < event.results.length; i++) if (event.results[i].isFinal) transcript += event.results[i][0].transcript;
      if (transcript) setText(previous => `${previous}${previous ? ' ' : ''}${transcript}`);
    };
    instance.onend = () => setListening(false);
    instance.onerror = event => { setListening(false); setError(`Голосовой ввод недоступен: ${event.error}`); };
    return () => { instance.onresult = null; instance.onend = null; instance.onerror = null; instance.abort(); };
  }, []);

  async function addFiles(files: File[]) {
    if (!files.length) return;
    setLoading(true); setError('');
    try {
      const { parseFile } = await import('../core/fileParser');
      for (const file of files) {
        if (file.size > 20 * 1024 * 1024) { setError('Максимальный размер вложения — 20 МБ.'); continue; }
        const parsed = await parseFile(file);
        if (parsed.type === 'error') { setError(parsed.error || 'Ошибка чтения файла'); setAttachments(previous=>[...previous,{name:parsed.name,type:file.type||'application/octet-stream',error:parsed.error||'Ошибка чтения файла'}]); continue; }
        setAttachments(previous => [...previous, { name: parsed.name, type: file.type || 'text/plain', dataUrl: parsed.dataUrl, text: parsed.content,document:parsed.document }]);
      }
    } catch (error) { setError(errorMessage(error)); }
    finally { setLoading(false); setMenu(false); }
  }
  async function pickFiles(imagesOnly: boolean) {
    if (!isTauri()) { (imagesOnly ? imageInput : fileInput).current?.click(); return; }
    setLoading(true);
    try { await addFiles(await chooseFiles(imagesOnly)); }
    catch (error) { setError(errorMessage(error)); }
    finally { setLoading(false); setMenu(false); }
  }
  async function send() {
    if (isStreaming || loading || (!text.trim() && !attachments.length)) return;
    if(externalCount&&!consent){setError('Подтвердите передачу материалов выбранному внешнему провайдеру.');return;}
    if (!await onSend(expandCodingCommand(text.trim()), attachments, search,externalCount>0&&consent)) return;
    recognition.current?.stop(); setText(''); setAttachments([]); setError(''); setMenu(false);setConsent(false);
  }
  return <div className="composer-container">
    <input hidden type="file" multiple ref={fileInput} onChange={event => { void addFiles(Array.from(event.target.files || [])); event.target.value = ''; }}/>
    <input hidden type="file" multiple accept="image/*" ref={imageInput} onChange={event => { void addFiles(Array.from(event.target.files || [])); event.target.value = ''; }}/>
    <div className="composer-box">
      {draft && <div className="edit-banner">{draft.index === undefined ? 'Контекст из проекта · новое сообщение' : 'Редактирование · последующие ответы будут заменены'}<button className="icon-btn" aria-label="Отменить редактирование" onClick={onCancelEdit}><X size={14}/></button></div>}
      {/^\/\w*$/.test(text) && <div className="composer-commands">{CODING_COMMANDS.filter(item => item.name.startsWith(text)).map(item => <button key={item.name} title={item.prompt} onClick={() => { setText(item.name + ' '); textareaRef.current?.focus(); }}>{item.name}<small>{item.label}</small></button>)}</div>}
      {loading && <div className="edit-banner">Читаю вложения…</div>}
      {externalCount>0&&<label className="attachment-consent"><input type="checkbox" checked={consent} onChange={event=>{setConsent(event.target.checked);setError('');}}/>Разрешаю передать материалы ({externalCount}) провайдеру {fileDestination} в этом запросе. Контекст может включать историю, память, правки, данные форм и результаты локальных инструментов.</label>}
      {error && <div className="composer-error" role="alert"><AlertCircle size={14}/>{error}</div>}
      {attachments.length > 0 && <div className="composer-attachments">{attachments.map((attachment, index) => <div className="attachment-preview" key={`${attachment.name}-${index}`}>
        {attachment.dataUrl ? <img src={attachment.dataUrl} alt={attachment.name}/> : <FileText size={18}/>}<span title={attachment.error||attachment.document?.warnings.join('\n')}>{attachment.error?'⚠ ':''}{attachment.name}</span><button aria-label={`Убрать ${attachment.name}`} onClick={() => setAttachments(previous => previous.filter((_, i) => i !== index))}><X size={13}/></button>
      </div>)}</div>}
      <textarea ref={textareaRef} rows={1} aria-label="Сообщение" value={text} placeholder="Спросите что-нибудь…" onChange={event => setText(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send(); } }}/>
      <div className="composer-toolbar"><div className="toolbar-left"><div className="menu-container" ref={menuRef}>
        <button className="tool-btn" title="Прикрепить файлы" aria-label="Прикрепить файлы" disabled={loading || isStreaming} onClick={() => setMenu(!menu)}><Plus size={20}/></button>
        {menu && <div className="attachment-menu"><button onClick={() => void pickFiles(false)}><FileText size={16}/>Файлы</button><button onClick={() => void pickFiles(true)}><ImageIcon size={16}/>Изображения</button>{[['image','Генерация фото'],['video','Генерация видео'],['deep','Глубокое мышление'],['goal','Режим цели'],['plan','Режим планирования']].map(([id,label])=><button key={id} onClick={()=>{onMode?.(id);setMenu(false);}}>{label}</button>)}<button onClick={()=>{onMemory?.();setMenu(false);}}>Память</button>{tools.filter(t=>t.enabled).map(tool=><button key={tool.id} onClick={()=>{setText('/tool '+tool.id+' ');setMenu(false);}}>{tool.name}</button>)}</div>}
      </div><button className={`tool-btn ${search !== 'off' ? 'active-search' : ''}`} title="Поиск: авто → всегда → выключен" aria-label="Поиск в интернете" aria-pressed={search === 'on'} onClick={() => setSearch(search === 'auto' ? 'on' : search === 'on' ? 'off' : 'auto')}><Globe size={18}/><span>{search === 'auto' ? 'Авто' : search === 'on' ? 'Поиск' : 'Без поиска'}</span></button>
        {onResearchMode&&<select className="research-depth-select" aria-label="Режим исследования" value={researchMode} disabled={isStreaming} onChange={event=>onResearchMode(event.target.value as ResearchMode)}><option value="fast">Fast</option><option value="smart">Smart</option><option value="deep">Deep Research</option></select>}
        <button className={`tool-btn ${listening ? 'listening' : ''}`} disabled={!voiceSupported || isStreaming} title={voiceSupported ? 'Голосовой ввод' : 'Голосовой ввод не поддерживается этим WebView'} aria-label="Голосовой ввод" onClick={() => {
          try { if (listening) recognition.current?.stop(); else { recognition.current?.start(); setListening(true); } } catch (error) { setError(errorMessage(error)); }
        }}>{listening ? <MicOff size={18}/> : <Mic size={18}/>}</button>
      {accessControl}</div><div className="composer-model-controls">{controls}</div>{isStreaming ? <button className="send-btn stop" title="Остановить" aria-label="Остановить генерацию" onClick={onStop}><Square size={14} fill="currentColor"/></button>
        : <button className="send-btn" title="Отправить" aria-label="Отправить сообщение" disabled={loading || (!text.trim() && !attachments.length)} onClick={send}><ArrowUp size={18}/></button>}</div>
    </div><div className="composer-footer">DabsteB (DB AI) может ошибаться. Проверяйте важную информацию.</div>
  </div>;
}
