import {invoke} from '@tauri-apps/api/core';
import {PROVIDERS} from '../config/providers';
import {isTauri} from './native';
import type {AppSettings} from './types';
import type {HttpTool} from './custom-tools';

const BACKUP='ai-hub-settings-before-model-catalog-v1';
type Keys=Record<string,string>;
const searchConnections={tavily:'https://api.tavily.com/search',brave:'https://api.search.brave.com',serper:'https://google.serper.dev'};
const toolTarget=(tool:HttpTool)=>JSON.stringify(['http',tool.id,tool.endpoint,tool.keyHeader||'Authorization']);

function modelAndSearchTargets(settings:AppSettings):Map<string,string> {
  const entries = [...PROVIDERS,...(settings.customProviders||[])].map(provider=>[
    provider.id, JSON.stringify(['model',provider.id,provider.protocol||'openai',provider.endpoint,provider.modelsEndpoint||'']),
  ] as const);
  return new Map([...entries,...Object.entries(searchConnections).map(([name,url])=>[name,JSON.stringify(['search',name,url])] as const)]);
}
function credentialValues(settings:AppSettings):Map<string,string> {
  const credentials=new Map([...modelAndSearchTargets(settings)].map(([name,target])=>[target,settings.apiKeys[name]||'']));
  for(const tool of [...(settings.customTools||[]),settings.customSearch,settings.customLocalSearch]){
    if(tool)credentials.set(toolTarget(tool),tool.key||'');
  }
  return credentials;
}

export function settingsSecrets(settings:AppSettings):string[] {
  return [...credentialValues(settings).values()].filter(Boolean);
}

export async function restoreCredentials(settings:AppSettings):Promise<AppSettings> {
  if(!isTauri())return settings;
  const restored=new Map<string,string>();
  await Promise.all([...credentialValues(settings)].map(async ([connection,legacy])=>{
    const saved=await invoke<string|null>('credential_read',{connection});
    if(saved!==null)restored.set(connection,saved);
    else if(legacy){
      await invoke('credential_write',{connection,key:legacy});
      restored.set(connection,legacy);
    }
  }));
  const apiKeys:Keys={searxng:settings.apiKeys.searxng||''};
  for(const [name,target] of modelAndSearchTargets(settings)){
    const key=restored.get(target);
    if(key)apiKeys[name]=key;
  }
  const hydrate=(tool:HttpTool)=>({...tool,key:restored.get(toolTarget(tool))||''});
  return {...settings,apiKeys,customTools:settings.customTools?.map(hydrate),
    customSearch:settings.customSearch&&hydrate(settings.customSearch),customLocalSearch:settings.customLocalSearch&&hydrate(settings.customLocalSearch)};
}

function withoutSecrets<T extends Partial<AppSettings>>(settings:T):T {
  const remove=(tool:HttpTool)=>({...tool,key:undefined});
  return {...settings,apiKeys:settings.apiKeys?.searxng?{searxng:settings.apiKeys.searxng}:{},
    customTools:settings.customTools?.map(remove),
    customSearch:settings.customSearch&&remove(settings.customSearch),customLocalSearch:settings.customLocalSearch&&remove(settings.customLocalSearch)};
}

let writeQueue=Promise.resolve();
let committed:AppSettings|undefined;

export function saveSettings(storageKey:string,settings:AppSettings,initial:AppSettings):Promise<void> {
  writeQueue=writeQueue.catch(()=>{}).then(async ()=>{
    if(isTauri()){
      const old=credentialValues(committed||initial), next=credentialValues(settings);
      for(const [connection,key] of next){
        if(key!==(old.get(connection)||''))await invoke('credential_write',{connection,key:key||null});
      }
      for(const [connection,key] of old){
        if(key&&!next.has(connection))await invoke('credential_write',{connection,key:null});
      }
      committed=settings;
    }
    localStorage.setItem(storageKey,JSON.stringify(withoutSecrets(settings)));
    const backup=localStorage.getItem(BACKUP);
    if(backup){
      let sanitized:string;
      try{sanitized=JSON.stringify(withoutSecrets(JSON.parse(backup)));}catch{sanitized='{}';}
      if(sanitized!==backup)localStorage.setItem(BACKUP,sanitized);
    }
  });
  return writeQueue;
}
