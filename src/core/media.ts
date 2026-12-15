import { safeWebUrl } from './native';
import { imageData, type ResponseAsset } from './response-assets';
import type { ProviderConfig } from '../config/providers';

export interface MediaTarget { chatId:string|null; projectId:string|null }

export function restoreImages(value:unknown):string[]|null {
  if(!Array.isArray(value)||!value.length||value.length>32)return null;
  const images:string[]=[];
  for(const entry of value){
    if(typeof entry!=='string')return null;
    const url=imageData(entry)?entry:safeWebUrl(entry);
    if(!url)return null;
    images.push(url);
  }
  return images;
}

// Only records attached to this exact answer can satisfy its generated-* links.
export function generatedAssets(images?:string[]):ResponseAsset[]{
  return (images||[]).map((value,index)=>({
    id:'generated-'+index, kind:'image', origin:'generated', name:'Изображение '+(index+1),
    ...(imageData(value)?{dataUrl:value}:{url:value}),
  }));
}

export function imageMarkdown(images:string[]):string {
  return images.map((_,i)=>`![Изображение ${i+1}](asset:generated-${i})`).join('\n\n');
}

// Use only for the exact old MediaStudio record, never general Markdown from a model.
export function legacyImages(content:string):string[]|null {
  const links=content.split('\n\n',33);
  if(links.length>32)return null;
  const images=links.map((link,i)=>{
    const start=`![Изображение ${i+1}](`;
    return link.startsWith(start)&&link.endsWith(')') ? link.slice(start.length,-1) : '';
  });
  return restoreImages(images);
}

export interface MediaResult { kind:'image'|'video'; prompt:string; model:string; provider:string; urls:string[] }
export function mediaUrls(data:unknown, container=''):string[] {
  if(typeof data==='string'){
    if(container==='b64_json'&&/^[a-z0-9+/=\r\n]+$/i.test(data))return ['data:image/png;base64,'+data.replace(/[\r\n]/g,'')];
    const url=['url','image_url','video_url','output','data'].includes(container)&&safeWebUrl(data);
    return url?[url]:[];
  }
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
