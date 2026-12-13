import {useEffect,useRef,useState} from 'react';
import {Image as ImageIcon} from 'lucide-react';
import {publicImage,publicUrl} from '../../core/research/public-network';
export function SafeMedia({url,title,onClick}:{url:string;title:string;onClick?:()=>void}){
  const root=useRef<HTMLSpanElement>(null);const [visible,setVisible]=useState(typeof IntersectionObserver==='undefined');
  useEffect(()=>{if(visible||!root.current||typeof IntersectionObserver==='undefined')return;const observer=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting)){setVisible(true);observer.disconnect();}},{rootMargin:'200px'});observer.observe(root.current);return()=>observer.disconnect();},[visible]);
  const [data,setData]=useState('');const [error,setError]=useState(false);
  useEffect(()=>{const controller=new AbortController();setData('');setError(false);if(!visible)return;if(!publicUrl(url)){setError(true);return;}
    void publicImage(url,controller.signal).then(setData).catch(()=>{if(!controller.signal.aborted)setError(true);});return()=>controller.abort();
  },[url,visible]);
  return <span ref={root} className="research-media-image">{data&&!error?<img loading="lazy" src={data} alt={title} onClick={onClick} tabIndex={onClick?0:undefined} role={onClick?'button':undefined} onKeyDown={event=>{if(onClick&&(event.key==='Enter'||event.key===' ')){event.preventDefault();onClick();}}} onError={()=>setError(true)}/>:<span aria-label={error?'Превью недоступно':'Загрузка превью'}><ImageIcon size={23}/><small>{error?'Превью недоступно':'Загрузка…'}</small></span>}</span>;
}
