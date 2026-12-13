import {useEffect,useRef,useState} from 'react';

export function usePanelResize(key:string,initial=400){
  const [width,setWidth]=useState(()=>{try{return Math.max(300,Math.min(760,Number(localStorage.getItem(key))||initial));}catch{return initial;}});
  const drag=useRef<{x:number;width:number}|null>(null);
  useEffect(()=>{
    const move=(event:PointerEvent)=>{if(drag.current)setWidth(Math.max(300,Math.min(760,window.innerWidth*.65,drag.current.width+drag.current.x-event.clientX)));};
    const end=()=>{drag.current=null;};
    window.addEventListener('pointermove',move);window.addEventListener('pointerup',end);window.addEventListener('pointercancel',end);
    return ()=>{window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',end);window.removeEventListener('pointercancel',end);};
  },[]);
  useEffect(()=>{try{localStorage.setItem(key,String(width));}catch{/* Width preference is optional. */}},[key,width]);
  return {width,handle:{role:'separator' as const,tabIndex:0,'aria-label':'Изменить ширину панели','aria-orientation':'vertical' as const,'aria-valuemin':300,'aria-valuemax':760,'aria-valuenow':Math.round(width),onPointerDown:(event:React.PointerEvent)=>{event.preventDefault();drag.current={x:event.clientX,width};},onKeyDown:(event:React.KeyboardEvent)=>{if(['ArrowLeft','ArrowRight'].includes(event.key)){event.preventDefault();setWidth(value=>Math.max(300,Math.min(760,value+(event.key==='ArrowLeft'?24:-24))));}}}};
}
