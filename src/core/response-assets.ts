import type {Attachment} from './providers/openai-compatible';
import type {ResearchReport} from './research/types';
import type {ExecutionRun} from './execution';
import type {Artifact} from './artifacts';
import {attachmentId} from './documents';
import type {UIDocument,UINode} from './dynamic-ui';

export interface ResponseAsset {
  id:string;name:string;kind:'image'|'file'|'video';origin:'attachment'|'web'|'created'|'artifact'|'generated';
  dataUrl?:string;text?:string;url?:string;sourceUrl?:string;path?:string;caption?:string;artifactId?:string;thumbnail?:string;
}
export function imageData(value:string):boolean {
  return value.length<=28*1024*1024&&/^data:image\/(?:png|jpeg|webp|gif);base64,[a-z\d+/=\r\n]+$/i.test(value);
}
const key=(text:string)=>{let hash=2166136261;for(const c of text)hash=Math.imul(hash^c.charCodeAt(0),16777619);return (hash>>>0).toString(36);};
/** References are resolved from actual data, never from model-supplied local paths. */
export function responseAssets(files:Attachment[]=[],report?:ResearchReport,run?:ExecutionRun,artifacts:Artifact[]=[]):ResponseAsset[] {
  const assets:ResponseAsset[]=files.map((file,index)=>({file,index})).filter(({file})=>!file.error).map(({file,index})=>({id:attachmentId(file,index),name:file.name,kind:file.dataUrl&&imageData(file.dataUrl)?'image':'file',origin:'attachment',dataUrl:file.dataUrl&&imageData(file.dataUrl)?file.dataUrl:undefined,text:file.text,caption:file.document?.warnings.join(' · ')}));
  for(const image of report?.images||[])assets.push({id:'web-'+key(image.url),name:image.title,kind:'image',origin:'web',url:image.url,sourceUrl:image.sourceUrl,caption:[image.author,image.license].filter(Boolean).join(' · ')});
  for(const video of report?.videos||[])assets.push({id:'video-'+key(video.url),name:video.title,kind:'video',origin:'web',url:video.url,sourceUrl:video.sourceUrl,thumbnail:video.thumbnail,caption:[video.author,video.publishedAt].filter(Boolean).join(' · ')});
  for(const event of run?.events||[]){
    if(event.payload.tool!=='create_file'||event.status!=='completed'||!event.payload.result)continue;
    try{const receipt=JSON.parse(event.payload.result) as {Verified?:unknown;FullName?:unknown};if(receipt.Verified!==true||typeof receipt.FullName!=='string'||!/^(?:[a-z]:[\\/]|\\\\)/i.test(receipt.FullName)||/[\0\r\n]/.test(receipt.FullName))continue;
      const path=receipt.FullName;assets.push({id:'created-'+key(path),name:path.split(/[\\/]/).pop()||'Файл',kind:'file',origin:'created',path});
    }catch{/* Old receipts remain in the execution log. */}
  }
  for(const artifact of artifacts)assets.push({id:'artifact-'+key(artifact.id),name:artifact.name,kind:'file',origin:'artifact',text:artifact.content,artifactId:artifact.id});
  return [...new Map(assets.map(asset=>[asset.id,asset])).values()];
}
export function assetPrompt(assets:ResponseAsset[]):string {
  if(!assets.length)return '';
  return 'Материалы ответа (только существующие ссылки): '+JSON.stringify(assets.slice(0,12).map(({id,name,kind})=>({id,name,kind})))+'. Размещай нужные материалы рядом с объясняющим абзацем, а не обязательным приложением в конце. Markdown ![подпись](asset:ID) — изображение; [название](asset:ID) — файл/видео. Для нескольких материалов можно вставить блок ```dabsteb-response с JSON {"schemaVersion":1,"blocks":[{"id":"media1","type":"media","assetIds":["ID"],"layout":"grid","caption":"Подпись"}]}. layout: wide|aside|grid|carousel|compare (compare ровно 2 материала). Не придумывай ID, URL и пути; не добавляй декоративные изображения. Если подходящее изображение уже есть во вложениях или найденных материалах и оно помогает понять ответ, встрои одну-две иллюстрации рядом с соответствующим текстом. dabsteb-ui image/file сохраняет прежний формат.';
}
export function localProvider(endpoint:string):boolean {
  try{return ['localhost','127.0.0.1','[::1]','::1'].includes(new URL(endpoint).hostname);}catch{return false;}
}
export function validateUIAssets(document:UIDocument,assets:ResponseAsset[]):void {
  const walk=(nodes:UINode[])=>{for(const node of nodes){
    if((node.type==='image'||node.type==='file')&&!assets.some(asset=>asset.id===node.asset&&asset.kind===node.type))throw new Error('Материал '+node.asset+' не найден. Используй только идентификаторы существующих материалов; файл не создавался.');
    if(node.children)walk(node.children);for(const tab of node.tabs||[])walk(tab.children);
  }};walk(document.components);
}
