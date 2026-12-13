import { safeWebUrl } from './native';
import type { ProviderConfig } from '../config/providers';

export interface MediaResult { kind:'image'|'video'; prompt:string; model:string; provider:string; urls:string[] }
export function mediaUrls(data:unknown, container=''):string[] {
  if(typeof data==='string')return ['url','image_url','video_url','output','data'].includes(container)&&safeWebUrl(data)?[data]:container==='b64_json'&&/^[a-z0-9+/=\r\n]+$/i.test(data)?['data:image/png;base64,'+data]:[];
  if(Array.isArray(data))return data.flatMap(item=>mediaUrls(item,container));
  if(!data||typeof data!=='object')return [];
  return [...new Set(Object.entries(data).flatMap(([key,value])=>mediaUrls(value,key)))];
}
export function mediaRequest(provider:ProviderConfig,kind:'image'|'video',model:string,prompt:string,job='') {
  if(job&&provider.id!=='polza')throw new Error('Проверка фоновых задач поддерживается для Polza Media API.');
  if(kind==='video'&&provider.id!=='polza')throw new Error('Видео подключено через Polza Media API.');
  const url=job?`https://polza.ai/api/${kind==='image'?'v2':'v1'}/media/${encodeURIComponent(job)}`:provider.id==='polza'?`https://polza.ai/api/${kind==='image'?'v2/images/generations':'v1/media'}`:new URL('images/generations',provider.endpoint.replace(/chat\/completions\/?$/,'')).href;
  return {url,method:job?'GET':'POST',...(!job?{body:JSON.stringify(kind==='image'?{model,prompt,n:1}:{model,input:{prompt},async:true})}:{})};
}
