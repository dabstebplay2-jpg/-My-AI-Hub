import {readFile,stat} from '@tauri-apps/plugin-fs';
import {useState} from 'react';
import {createPortal} from 'react-dom';
import {FileText,Maximize2,X,Download} from 'lucide-react';
import type {ResponseAsset as Asset} from '../core/response-assets';
import {imageData} from '../core/response-assets';
import {SafeMedia} from './research/PublicImage';
import {openWebUrl,saveTextFile} from '../core/native';
import {useDialog} from './useDialog';

function AssetDialog({asset,onClose}:{asset:Asset;onClose:()=>void}){
  const ref=useDialog(onClose);
  return <div className="modal-overlay" onClick={onClose}><div ref={ref} role="dialog" aria-modal="true" aria-label={asset.name} className="modal-content response-asset-dialog" onClick={event=>event.stopPropagation()}><header><h3>{asset.name}</h3><button className="icon-btn" aria-label="Закрыть просмотр материала" onClick={onClose}><X size={19}/></button></header>{asset.kind==='image'?asset.dataUrl&&imageData(asset.dataUrl)?<img src={asset.dataUrl} alt={asset.name}/>:asset.url?<SafeMedia url={asset.url} title={asset.name}/>:null:<pre>{asset.text||'В файле нет доступного текстового содержимого.'}</pre>}{asset.caption&&<p>{asset.caption}</p>}{asset.sourceUrl&&<button className="secondary-btn" onClick={()=>void openWebUrl(asset.sourceUrl!)}>Открыть источник</button>}</div></div>;
}
export function ResponseAsset({asset,label,caption}:{asset?:Asset;label?:string;caption?:string}){
  const [preview,setPreview]=useState<Asset|null>(null);
  const [error,setError]=useState('');const [loading,setLoading]=useState(false);
  if(!asset)return <span className="asset-unavailable">Материал недоступен в истории. Исходный файл не подменялся.</span>;
  if(asset.kind==='video')return <span className="response-asset video"><button className="response-file" onClick={()=>{if(asset.url)void openWebUrl(asset.url).catch(()=>setError('Не удалось открыть видео.'));}}>{asset.thumbnail&&<SafeMedia url={asset.thumbnail} title={asset.name}/>}<span>▷ {label||asset.name}</span></button><span className="asset-caption">{caption||asset.caption} · Найденное видео; содержимое не проверено просмотром</span>{error&&<span role="alert">{error}</span>}</span>;
  const open=async()=>{
    setError('');if(!asset.path){setPreview(asset);return;}setLoading(true);
    try{
      // Explicit user action, using the existing native FS scope. Never evaluate the file.

      if((await stat(asset.path)).size>20*1024*1024)throw new Error('Предпросмотр доступен для файлов до 20 МБ.');
      const bytes=await readFile(asset.path);const {parseFile}=await import('../core/fileParser');
      const result=await parseFile(new File([bytes],asset.name));if(result.type==='error')throw new Error(result.error);
      setPreview({...asset,text:result.content,dataUrl:result.dataUrl,kind:result.type==='image'?'image':'file'});
    }catch(e){setError(e instanceof Error?e.message:'Файл недоступен. Возможно, он перемещён или удалён.');}finally{setLoading(false);}
  };
  return <span className={`response-asset ${asset.kind}`}>
    {asset.kind==='image'?<><button className="inline-image-button" aria-label={'Открыть изображение: '+(label||asset.name)} onClick={()=>void open()}>{asset.dataUrl?<img src={asset.dataUrl} alt={label||asset.name}/>:asset.url?<SafeMedia url={asset.url} title={label||asset.name}/>:null}<Maximize2 size={15}/></button>{(caption||asset.caption)&&<span className="asset-caption">{caption||asset.caption}</span>}</>:<button className="response-file" disabled={loading} onClick={()=>void open()}><FileText size={20}/><span><strong>{label||asset.name}</strong><small>{asset.path||({attachment:'Вложение',artifact:'Артефакт',created:'Созданный файл',web:'Источник',generated:'Генерация'}[asset.origin])}{loading?' · Читаю…':''}</small></span></button>}
    {asset.text!==undefined&&asset.kind==='file'&&<button className="icon-btn" title="Сохранить текст (.txt)" aria-label={'Сохранить текст (.txt) из '+asset.name} onClick={()=>void saveTextFile(asset.text!,/\.txt$/i.test(asset.name)?asset.name:asset.name+'.txt').catch(()=>setError('Не удалось сохранить текст.'))}><Download size={15}/></button>}
    {error&&<span className="inline-error" role="alert">{error}</span>}{preview&&createPortal(<AssetDialog asset={preview} onClose={()=>setPreview(null)}/>,document.body)}
  </span>;
}
