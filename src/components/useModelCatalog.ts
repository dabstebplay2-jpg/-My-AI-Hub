import {useEffect,useRef,useState} from 'react';
import {allProviders} from '../config/providers';
import type {AppSettings} from '../core/types';
import {cacheIdentity,connectionConfigured,loadCatalog,readCatalogCache,writeCatalogCache,withModelOverrides,type ProviderCatalog} from '../core/model-catalog';

interface CatalogJob {signature:string; controller:AbortController; catalog:ProviderCatalog}

export function useModelCatalog(settings:AppSettings){
  const [catalogs,setCatalogs]=useState<ProviderCatalog[]>([]);
  const jobs=useRef(new Map<string,CatalogJob>());
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    const connections=allProviders().filter(p=>connectionConfigured(p,settings.apiKeys[p.id]));
    const publish=()=>setCatalogs(connections.flatMap(p=>jobs.current.get(p.id)?.catalog||[]));
    let changed=false;
    for(const [id,job] of jobs.current)if(!connections.some(p=>p.id===id)){job.controller.abort();jobs.current.delete(id);changed=true;}
    for(const p of connections){
      const key=settings.apiKeys[p.id]||'';
      // Credentials only live in memory; cache identities never contain keys.
      const signature=JSON.stringify([cacheIdentity(p),p.name,p.models,key,revision]);
      if(jobs.current.get(p.id)?.signature===signature)continue;
      jobs.current.get(p.id)?.controller.abort();
      const controller=new AbortController();
      const cached=readCatalogCache(p);
      const job:CatalogJob={signature,controller,catalog:{...cached,status:'loading'}};
      jobs.current.set(p.id,job);changed=true;
      void loadCatalog(p,key,cached,controller.signal).then(catalog=>{
        if(controller.signal.aborted||jobs.current.get(p.id)!==job)return;
        job.catalog=catalog;writeCatalogCache(p,catalog);
        // Use the current jobs, not the connection list captured by this request.
        setCatalogs(current=>current.map(c=>c.id===p.id?catalog:c));
      }).catch(()=>{/* Aborted by a changed or removed connection. */});
    }
    if(changed)publish();
  },[settings.apiKeys,settings.customProviders,revision]);
  useEffect(()=>()=>{for(const job of jobs.current.values())job.controller.abort();jobs.current.clear();},[]);
  // Refresh on returning to the app after a stale catalog, including recovery of
  // an offline local server. One subscription, cleaned up on every replacement.
  useEffect(()=>{const focus=()=>{if(catalogs.some(c=>c.status==='offline'||c.status!=='loading'&&Date.now()-(c.updatedAt||0)>300000))setRevision(v=>v+1);};window.addEventListener('focus',focus);return()=>window.removeEventListener('focus',focus);},[catalogs]);
  // Immediately hide a removed key or changed endpoint, before effects run.
  return {catalogs:catalogs.filter(c=>allProviders().some(p=>p.id===c.id&&p.endpoint===c.endpoint&&connectionConfigured(p,settings.apiKeys[p.id]))).map(c=>({...c,models:c.models.map(m=>withModelOverrides(m,settings.modelOverrides?.[m.key]))})),refresh:()=>setRevision(v=>v+1)};
}
