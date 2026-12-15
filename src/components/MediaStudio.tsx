import { useRef, useState } from 'react';
import { allProviders,getProvider } from '../config/providers';
import { request } from '../core/native';
import { mediaRequest,mediaUrls,restoreImages,type MediaResult,type MediaTarget } from '../core/media';
import { useDialog } from './useDialog';
type Kind='image'|'video';
interface Draft {target?:MediaTarget;providerId:string;model:string;prompt:string;job:string;completed?:string;urls?:string[]}
function loadDraft(kind:Kind):Draft {try{const d=JSON.parse(localStorage.getItem('dabsteb-media-'+kind)||'null');if(d&&typeof d.job==='string'&&typeof d.prompt==='string'&&typeof d.model==='string'&&typeof d.providerId==='string')return {...d,urls:mediaUrls({data:d.urls})};}catch{}return {providerId:'polza',model:kind==='image'?'gpt-image-1':'gemini-omni-video',prompt:'',job:''};}
function saveDraft(kind:Kind,draft:Draft){try{localStorage.setItem('dabsteb-media-'+kind,JSON.stringify(draft));return true;}catch{return false;}}
export function MediaStudio({kind,keys,onClose,onResult,target}:{kind:Kind;keys:Record<string,string>;onClose:()=>void;target?:MediaTarget;onResult?:(result:MediaResult,origin?:MediaTarget)=>boolean|void}) {
 const [draft,setDraft]=useState(()=>loadDraft(kind));
 const {providerId,model,prompt,job}=draft;
 const [urls,setUrls]=useState<string[]>(draft.urls||[]),[status,setStatus]=useState(draft.urls?.length?'Готово. Результат уже получен.':''),[busy,setBusy]=useState(false);
 const published=useRef(new Set<string>()),ref=useDialog(onClose);
 const change=(fields:Partial<Draft>)=>setDraft(previous=>({...previous,...fields}));
 async function run(check=false){setBusy(true);setStatus('');try{
   const provider=getProvider(providerId),key=keys[providerId];if(!key&&provider.requiresKey)throw new Error('Добавьте ключ этого провайдера в настройках.');
   const payload=mediaRequest(provider,kind,model,prompt,check?job:'');
   const response=await request(payload.url,{method:payload.method,headers:{...(key?{Authorization:`Bearer ${key}`} : {}),'Content-Type':'application/json'},...(payload.body?{body:payload.body}:{}),signal:AbortSignal.timeout(90000)});
   if(!response.ok)throw new Error(`Media API: HTTP ${response.status} · ${(await response.text()).slice(0,400).replaceAll(key||'__empty_key__','[ключ скрыт]')}`);
   const data=await response.json();if(data.status==='failed'||data.error)throw new Error('Генерация не удалась: '+(data.error?.message||data.error||'ошибка сервера'));
   const found=mediaUrls(data);
   const id=String(data.id||data.taskId||data.task_id||job||'');
   if(!found.length&&!id)throw new Error('API не вернул результат или ID задачи.');
   if(kind==='image'&&found.length&&!restoreImages(found))throw new Error('Изображение слишком большое или не поддерживается.');
   const origin=check?draft.target:target;
   setUrls(found);
   const next={...draft,job:id,target:origin,urls:found.filter(url=>!url.startsWith('data:'))};
   if(found.length){
     const signature=id||found.filter(url=>!url.startsWith('data:')).join()||crypto.randomUUID();
     if(draft.completed!==signature&&!published.current.has(signature)){
       published.current.add(signature);
       next.completed=signature;
       const added=onResult?.({kind,prompt,model,provider:provider.name,urls:found},origin);
       setStatus(added===false?'Готово. Выберите чат после закрытия окна.':'Готово. Результат добавлен в исходный чат. Ссылка сервера может иметь ограниченный срок хранения.');
     }else setStatus('Готово. Результат уже получен.');
   }else setStatus(`Статус: ${data.status||'задача принята'}. Проверяйте кнопкой ниже; генерация повторно не отправляется.`);
   change(next);
   if(!saveDraft(kind,next))setStatus(value=>value+' Не удалось сохранить задачу. Скопируйте её ID перед закрытием окна.');
 }catch(e){setStatus(e instanceof Error?e.message:String(e));}finally{setBusy(false);}}
 return <div className="modal-overlay"><div className="settings-modal-large" role="dialog" aria-modal="true" aria-label={kind==='image'?'Генерация фото':'Генерация видео'} ref={ref}>
 <div className="settings-header"><h2>{kind==='image'?'Генерация фото':'Генерация видео'}</h2><button className="icon-btn" aria-label="Закрыть генерацию" onClick={onClose}>×</button></div>
 <div className="settings-content"><p className="settings-help">Отдельный платный API-запрос после нажатия «Создать». Доступность модели зависит от провайдера и ключа. Закрытие окна не отменяет принятую сервером генерацию; ID задачи сохраняется для проверки позже.</p>
 <label className="settings-label">Провайдер<select value={providerId} disabled={busy||!!job} onChange={e=>change({providerId:e.target.value})}>{allProviders().filter(p=>kind==='video'?p.id==='polza':!p.isLocal&&p.id!=='anthropic'&&p.protocol!=='anthropic').map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
 <label className="settings-label">Точный ID модели<input value={model} disabled={busy||!!job} onChange={e=>change({model:e.target.value})}/></label>
 <label className="settings-label">Описание<textarea rows={5} value={prompt} disabled={busy||!!job} onChange={e=>change({prompt:e.target.value})}/></label>
 <button className="btn-primary" disabled={busy||!prompt.trim()||!!job} onClick={()=>void run()}>Создать</button>
 {job&&providerId==='polza'&&<button className="secondary-btn" disabled={busy} onClick={()=>void run(true)}>Проверить статус</button>}{status&&<p role="status">{status}</p>}{job&&<code>Задача: {job}</code>}
 {urls.map(url=>kind==='video'?<video key={url} controls src={url} style={{width:'100%'}}/>:<img key={url} src={url} alt={prompt} style={{width:'100%'}}/>)}
 {(job||urls.length>0)&&<button className="text-btn" disabled={busy} onClick={()=>{change({job:'',target:undefined,completed:undefined,urls:undefined});setUrls([]);setStatus('');localStorage.removeItem('dabsteb-media-'+kind);}}>Новая генерация</button>}
 </div></div></div>;
}
