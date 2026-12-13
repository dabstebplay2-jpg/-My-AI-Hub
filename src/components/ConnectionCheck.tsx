import {useEffect,useRef,useState} from 'react';
import {allProviders} from '../config/providers';
import {request} from '../core/native';
import type {AppSettings} from '../core/types';

export function ConnectionCheck({settings}:{settings:AppSettings}){
  const providers=allProviders().filter(provider=>provider.modelsEndpoint);
  const [id,setId]=useState(providers.find(provider=>provider.id==='ollama')?.id||providers[0]?.id||'');
  const [status,setStatus]=useState('');
  const [busy,setBusy]=useState(false);
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  async function check(){
    const provider=providers.find(provider=>provider.id===id);if(!provider?.modelsEndpoint)return;
    controller.current?.abort();const current=new AbortController();controller.current=current;
    setBusy(true);setStatus('Проверяю подключение…');
    try{
      const key=settings.apiKeys[id];if(provider.requiresKey&&!key)throw new Error('Сначала добавьте API-ключ этого провайдера.');
      const response=await request(provider.modelsEndpoint,{signal:AbortSignal.any([current.signal,AbortSignal.timeout(10000)]),headers:provider.protocol==='anthropic'?{'x-api-key':key||'','anthropic-version':'2023-06-01'}:key?{Authorization:'Bearer '+key}:{}});
      if(response.status===403&&id==='ollama')throw new Error('Ollama: HTTP 403. Разрешите адрес приложения через OLLAMA_ORIGINS (http://tauri.localhost или https://tauri.localhost) и полностью перезапустите Ollama. Настройки сервера автоматически не меняются.');
      if(!response.ok)throw new Error(`Провайдер ответил HTTP ${response.status}. Проверьте адрес, ключ и доступность сервера.`);
      const data=await response.json();const models=Array.isArray(data.models)?data.models:Array.isArray(data.data)?data.data:[];
      setStatus(`Подключение работает. Моделей в ответе: ${models.length}.`);
    }catch(error){if(!current.signal.aborted)setStatus(error instanceof Error?error.message:'Проверка подключения не удалась.');}
    finally{if(controller.current===current&&!current.signal.aborted)setBusy(false);}
  }
  return <div className="connection-check"><label className="settings-label">Проверить провайдера<select value={id} disabled={busy} onChange={event=>{setId(event.target.value);setStatus('');}}>{providers.map(provider=><option key={provider.id} value={provider.id}>{provider.name}</option>)}</select></label><button className="secondary-btn" disabled={busy||!id} onClick={()=>void check()}>{busy?'Проверяю…':'Проверить подключение'}</button>{status&&<p role="status" className="settings-help">{status}</p>}</div>;
}
