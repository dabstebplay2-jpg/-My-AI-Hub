import {useEffect,useState} from 'react';
import {getCurrentWindow} from '@tauri-apps/api/window';
import {Minus,Square,Copy,X} from 'lucide-react';
import {BrandMark} from './Brand';

/** Native window actions only; no filesystem or command permissions. */
export function WindowTitleBar({native}:{native:boolean}) {
  const [maximized,setMaximized]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{
    if(!native)return;
    const win=getCurrentWindow();
    let disposed=false;
    const update=()=>{void win.isMaximized().then(value=>{if(!disposed)setMaximized(value);}).catch(()=>{});};
    update();
    const listener=win.onResized(update);
    return ()=>{disposed=true;void listener.then(unlisten=>unlisten()).catch(()=>{});};
  },[native]);
  if(!native)return null;
  const action=(run:()=>Promise<void>)=>{setError('');void run().catch(()=>setError('Не удалось выполнить действие окна'));};
  return <div className="window-titlebar" role="banner" aria-label="Окно DabsteB">
    <div className="window-drag" data-tauri-drag-region>
      <BrandMark/><span>DabsteB</span>
    </div>
    {error&&<span className="window-error" role="alert">{error}</span>}
    <div className="window-controls">
      <button aria-label="Свернуть окно" title="Свернуть" onClick={()=>action(()=>getCurrentWindow().minimize())}><Minus size={15}/></button>
      <button aria-label={maximized?'Восстановить размер окна':'Развернуть окно'} title={maximized?'Восстановить':'Развернуть'} onClick={()=>action(()=>getCurrentWindow().toggleMaximize())}>{maximized?<Copy size={13}/>:<Square size={13}/>}</button>
      <button className="window-close" aria-label="Закрыть приложение" title="Закрыть" onClick={()=>action(()=>getCurrentWindow().close())}><X size={17}/></button>
    </div>
  </div>;
}
