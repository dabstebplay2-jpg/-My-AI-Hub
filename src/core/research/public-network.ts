import {invoke,isTauri} from '@tauri-apps/api/core';

export function publicUrl(value:string):string|null{
  try{
    if(value.length>8192)return null;
    const url=new URL(value);const host=url.hostname.toLowerCase();
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.port&&!['80','443'].includes(url.port))return null;
    if(host==='localhost'||host.endsWith('.localhost')||/\.(?:local|internal|lan|home|test|invalid)$/.test(host)||!host.includes('.')&&!host.includes(':'))return null;
    if(host.startsWith('[')){
      const ip=host.slice(1,-1);if(!/^2[0-9a-f]{3}:/i.test(ip)||/^200[12]:|^2001:(?:0:|db8:)/i.test(ip))return null;
    }else if(/^\d+(?:\.\d+){3}$/.test(host)){
      const [a,b,c]=host.split('.').map(Number);
      if(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&(b===168||b===0)||a===100&&b>=64&&b<=127||a===198&&[18,19,51].includes(b)||a===203&&b===0&&c===113)return null;
    }
    url.hash='';return url.href;
  }catch{return null;}
}
export interface PublicData {url:string;mime:string;bytes:Uint8Array}
export type PublicFetcher=(url:string,kind?:'document'|'image',signal?:AbortSignal)=>Promise<PublicData>;
export const fetchPublic:PublicFetcher=async(value,kind='document',signal)=>{
  signal?.throwIfAborted();const url=publicUrl(value);if(!url)throw new Error('Нужен публичный HTTP(S) URL. Локальные адреса и нестандартные порты запрещены.');
  if(!isTauri())throw new Error('Защищённое чтение страниц доступно в настольном приложении.');
  const id=crypto.randomUUID();let rejectAbort:(reason:unknown)=>void=()=>{};
  const abort=()=>{void invoke('web_cancel',{id}).catch(()=>{});rejectAbort(signal?.reason||new DOMException('Остановлено','AbortError'));};
  const cancelled=new Promise<never>((_,reject)=>{rejectAbort=reject;});signal?.addEventListener('abort',abort,{once:true});
  try{
    signal?.throwIfAborted();
    const result=await Promise.race([invoke<{url:string;mime:string;bodyBase64:string}>('web_fetch_public',{id,url,kind}),cancelled]);
    signal?.throwIfAborted();
    return {url:result.url,mime:result.mime,bytes:Uint8Array.from(atob(result.bodyBase64),c=>c.charCodeAt(0))};
  }finally{signal?.removeEventListener('abort',abort);}
};
const previews=new Map<string,string>();
let activeImages=0;const imageQueue:(()=>void)[]=[];
export async function publicImage(url:string,signal?:AbortSignal):Promise<string>{
  if(previews.has(url))return previews.get(url)!;
  if(activeImages>=3)await new Promise<void>(resolve=>imageQueue.push(resolve));else activeImages++;
  try{
  signal?.throwIfAborted();const result=await fetchPublic(url,'image',signal);signal?.throwIfAborted();
  if(!/^image\/(?:jpeg|png|gif|webp|avif|x-icon|vnd\.microsoft\.icon)$/.test(result.mime))throw new Error('Ссылка не содержит изображение.');
  const binary=Array.from(result.bytes,byte=>String.fromCharCode(byte)).join('');const data=`data:${result.mime};base64,${btoa(binary)}`;
  if(data.length<1_000_000){previews.set(url,data);if(previews.size>24)previews.delete(previews.keys().next().value!);}
  return data;
  }finally{const next=imageQueue.shift();if(next)next();else activeImages--;}
}
export async function pool<T,R>(items:T[],concurrency:number,operation:(item:T,index:number)=>Promise<R>,signal?:AbortSignal):Promise<R[]>{
  let cursor=0;const result:R[]=new Array(items.length);
  await Promise.all(Array.from({length:Math.min(concurrency,items.length)},async()=>{while(cursor<items.length){signal?.throwIfAborted();const index=cursor++;result[index]=await operation(items[index],index);}}));
  return result;
}
