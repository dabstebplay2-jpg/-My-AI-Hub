import {parse} from 'parse5';
import type {Attachment} from './providers/openai-compatible';

export interface DocumentFragment {id:string;kind:'heading'|'paragraph'|'table'|'list';text:string;page?:number}
export interface AttachedDocument {version:1;id:string;format:string;characters:number;pages?:number;fragments:DocumentFragment[];warnings:string[];verbatim?:true}
export const DOCUMENT_LIMIT=500_000;
const FRAGMENT_LIMIT=4000;
const MAX_FRAGMENTS=2500;

export function makeDocument(name:string,format:string,blocks:Omit<DocumentFragment,'id'>[],pages?:number,verbatim=false):AttachedDocument {
  const id='doc_'+crypto.randomUUID();
  const fragments:DocumentFragment[]=[];
  let size=0;
  const warnings:string[]=[];
  outer:for(const block of blocks){
    const text=verbatim?block.text:block.text.replace(/\u0000/g,'').trim();
    for(let at=0;at<text.length;){
      if(fragments.length>=MAX_FRAGMENTS){warnings.push(`«${name}»: извлечение ограничено ${MAX_FRAGMENTS} фрагментами. Остальная часть не прочитана.`);break outer;}
      let end=Math.min(text.length,at+FRAGMENT_LIMIT,at+DOCUMENT_LIMIT-size);
      // Don't split a Unicode code point across two tool results.
      if(end>at&&end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]))end--;
      if(end===at){warnings.push(`«${name}»: извлечение ограничено ${DOCUMENT_LIMIT} символами. Остальная часть не прочитана.`);break outer;}
      const part=text.slice(at,end);
      fragments.push({...block,id:`${id}:${fragments.length+1}`,text:part});size+=part.length;
      at=end;
    }
  }
  return {version:1,id,format,characters:size,pages,fragments,warnings,...(verbatim?{verbatim:true}:{})};
}

export function restoreDocument(value:unknown):AttachedDocument|undefined{
  const object=(item:unknown):item is Record<string,unknown>=>!!item&&typeof item==='object'&&!Array.isArray(item);
  if(!object(value)||value.version!==1||typeof value.id!=='string'||!/^[A-Za-z0-9_:.-]{1,120}$/.test(value.id)||typeof value.format!=='string'||value.format.length>20||!Array.isArray(value.fragments))return;
  const warnings=Array.isArray(value.warnings)?value.warnings.filter((item):item is string=>typeof item==='string').slice(0,30).map(item=>item.slice(0,500)):[];
  const fragments:DocumentFragment[]=[];const ids=new Set<string>();let size=0;
  for(const item of value.fragments.slice(0,MAX_FRAGMENTS)){
    if(!object(item)||typeof item.id!=='string'||!/^[A-Za-z0-9_:.-]{1,160}$/.test(item.id)||ids.has(item.id)||typeof item.text!=='string'||!['heading','paragraph','table','list'].includes(String(item.kind)))return;
    if(size>=DOCUMENT_LIMIT)break;
    const text=item.text.slice(0,Math.min(FRAGMENT_LIMIT,DOCUMENT_LIMIT-size));
    if(text.length<item.text.length)warnings.push('Восстановленный фрагмент ограничен по объёму; часть текста не прочитана.');
    const page=typeof item.page==='number'&&Number.isSafeInteger(item.page)&&item.page>0&&item.page<=1000000?item.page:undefined;
    fragments.push({id:item.id,kind:item.kind as DocumentFragment['kind'],text,...(page?{page}:{})});ids.add(item.id);size+=text.length;
  }
  if(fragments.length<value.fragments.length)warnings.push('Восстановленное вложение ограничено по объёму; часть текста не прочитана.');
  const pages=typeof value.pages==='number'&&Number.isSafeInteger(value.pages)&&value.pages>0&&value.pages<=1000000?value.pages:undefined;
  return {version:1,id:value.id,format:value.format,characters:size,...(pages?{pages}:{}),fragments,warnings:warnings.slice(-30),...(value.verbatim===true?{verbatim:true}:{})};
}

// DOCX HTML is parsed as data. No HTML from a document is mounted in the app.
export function htmlDocumentBlocks(html:string):Omit<DocumentFragment,'id'>[]{
  const root=parse(html);
  type Node={nodeName:string;value?:string;childNodes?:Node[]};
  const text=(node:Node):string=>node.nodeName==='#text'?node.value||'':(node.childNodes||[]).map(text).join(node.nodeName==='tr'?' | ':'')+(['tr','li'].includes(node.nodeName)?'\n':'');
  const blocks:Omit<DocumentFragment,'id'>[]=[];
  function walk(node:Node):void{
    const name=node.nodeName;
    if(['script','style'].includes(name))return;
    const kind=/^h[1-6]$/.test(name)?'heading':name==='table'?'table':['ul','ol'].includes(name)?'list':name==='p'?'paragraph':null;
    if(kind){const value=kind==='table'?(node.childNodes||[]).map(text).join('\n'):text(node);if(value.trim())blocks.push({kind,text:value});return;}
    for(const child of node.childNodes||[])walk(child);
  }
  walk(root as Node);return blocks;
}

// Older answers reference attachment_N by position across the whole chat.
// Retain those links on migration and allocate new IDs only once, on admission.
export function identifyAttachments(files:Attachment[],legacyOffset?:number):Attachment[]{
  return files.map((file,index)=>{
    if(file.document||file.id&&/^attachment_[\w-]{1,60}$/.test(file.id))return file;
    return {...file,id:'attachment_'+(legacyOffset===undefined?crypto.randomUUID():legacyOffset+index+1)};
  });
}
export function attachmentId(file:Attachment,index:number):string{return file.document?.id||file.id||`attachment_${index+1}`;}
export function attachmentContext(files:Attachment[],budget=24_000):string {
  const share=Math.max(400,Math.floor(budget/Math.max(1,files.length)));
  return files.map((file,index)=>{
    const id=attachmentId(file,index);
    const heading=`[Вложение ${id}: ${JSON.stringify(file.name)}]`;
    if(file.error)return `${heading}\nОШИБКА ЧТЕНИЯ: ${file.error}. Содержимое недоступно. Сообщи об этом пользователю; не подменяй документ веб-поиском.`;
    if(file.dataUrl)return `${heading}\nИзображение. Текст OCR не извлекался; анализ изображения доступен только зрительной модели.`;
    const doc=file.document;
    if(!doc){const source=file.text||'';return `${heading}\n${source.slice(0,share)}${source.length>share?'\n[Передано начало. Полный текст доступен через read_attachment.]':''}`;}
    if(doc.verbatim){
      const source=file.text??doc.fragments.map(f=>f.text).join('');
      return [heading,...doc.warnings,source.slice(0,share),...(source.length>share?['[Передано начало. Остальные фрагменты доступны через read_attachment.]']:[])].join('\n');
    }
    let remaining=share;
    const snippets:string[]=[];
    for(const fragment of doc.fragments){
      if(remaining<=0)break;
      const block=`[${fragment.id}${fragment.page?`, стр. ${fragment.page}`:''}; ${fragment.kind}]\n${fragment.text}`;
      snippets.push(block.slice(0,remaining));remaining-=block.length;
    }
    return `${heading}\nФормат: ${doc.format}; ${doc.characters} символов${doc.pages?`; страниц: ${doc.pages}`:'; номера страниц не извлекались'}; фрагментов: ${doc.fragments.length}. Числа в идентификаторах — номера фрагментов, НЕ страницы. Страницы можно указывать только из явной метки «стр.».\n${doc.warnings.join('\n')}\n${snippets.join('\n\n')}${remaining<=0?'\n[Это выдержка, а не весь документ. Читай следующие фрагменты через read_attachment; не утверждай, что прочитан весь документ.]':''}`;
  }).join('\n\n');
}

export function readAttachment(files:Attachment[],id:string,start=1,count=4):string {
  let index=files.findIndex((file,i)=>attachmentId(file,i)===id);
  if(index<0)for(let i=files.length-1;i>=0;i--)if(files[i].name===id){index=i;break;}
  if(index<0)throw new Error('Вложение не найдено. Используй идентификатор из list_attachments.');
  const file=files[index];if(file.error)throw new Error(file.error);
  if(file.dataUrl)throw new Error('Это изображение: OCR не выполнялся. Требуется зрительная модель.');
  const fragments=file.document?.fragments||Array.from({length:Math.ceil((file.text||'').length/4000)},(_,i)=>({id:`${attachmentId(file,index)}:${i+1}`,text:file.text!.slice(i*4000,(i+1)*4000),page:undefined}));
  if(start>fragments.length)throw new Error(`Всего фрагментов: ${fragments.length}.`);
  return JSON.stringify({attachment:attachmentId(file,index),name:file.name,start,total:fragments.length,next:start+count<=fragments.length?start+count:null,warnings:file.document?.warnings||[],fragments:fragments.slice(start-1,start-1+count)});
}
