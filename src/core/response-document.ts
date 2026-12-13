import {extractUIBlocks,type UIBlock} from './dynamic-ui';
import type {ResponseAsset} from './response-assets';

export type ResponseBlock = {id:string}&(
  {type:'markdown';text:string}|
  {type:'media';assetIds:string[];layout:'wide'|'aside'|'grid'|'carousel'|'compare';caption?:string}|
  {type:'table';columns:string[];rows:(string|number)[][];caption?:string}|
  {type:'chart';kind:'bar'|'line'|'pie';title:string;unit:string;points:{label:string;value:number}[];sourceIds:string[]}|
  {type:'timeline';items:{date:string;text:string}[]}|
  {type:'details';title:string;text:string}|
  {type:'interactive';block:UIBlock});
export interface ResponseDocument {schemaVersion:1;blocks:ResponseBlock[]}
export interface ResponseData {provided:string[];evidence:{url:string;text:string}[]}
export function responseNumbers(texts:string[]):Set<number>{return new Set(texts.flatMap(s=>[...s.matchAll(/[+-]?\d+(?:[ \u00a0\u202f]\d{3})*(?:[.,]\d+)?/g)].map(m=>Number(m[0].replace(/[ \u00a0\u202f]/g,'').replace(',','.')))));}
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const text=(v:unknown,max=20000):v is string=>typeof v==='string'&&v.length<=max;
const array=(v:unknown,max:number):v is unknown[]=>Array.isArray(v)&&v.length<=max;
const finite=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=1e15;
/** All-or-nothing validation: unknown actions and URLs never enter the renderer. */
export function validateResponseDocument(raw:unknown,assets:ResponseAsset[],sources:string[]=[]):ResponseDocument {
 if(!object(raw)||raw.schemaVersion!==1||!array(raw.blocks,80)||Object.keys(raw).some(k=>!['schemaVersion','blocks'].includes(k)))throw new Error('Неподдерживаемая версия ответа');
 const ids=new Set<string>();
 const fields:Record<string,string[]>={markdown:['text'],media:['assetIds','layout','caption'],table:['columns','rows','caption'],chart:['kind','title','unit','points','sourceIds'],timeline:['items'],details:['title','text']};
 for(const b of raw.blocks){
  if(!object(b)||!text(b.id,100)||!b.id||ids.has(b.id)||typeof b.type!=='string'||!fields[b.type])throw new Error('Некорректный блок');
  ids.add(b.id);if(Object.keys(b).some(k=>!['id','type',...fields[b.type as string]].includes(k)))throw new Error('Неизвестное поле блока');
  if(b.caption!==undefined&&!text(b.caption,1000))throw new Error('Некорректная подпись');
  if(b.type==='markdown'||b.type==='details')if(!text(b.text)||b.type==='details'&&!text(b.title,200))throw new Error('Некорректный текст');
  if(b.type==='media'){
   if(!array(b.assetIds,12)||!b.assetIds.length||!['wide','aside','grid','carousel','compare'].includes(String(b.layout))||b.layout==='compare'&&b.assetIds.length!==2)throw new Error('Некорректная компоновка');
   if(b.assetIds.some(id=>!assets.some(a=>a.id===id)))throw new Error('Материал отсутствует в реестре');
  }
  if(b.type==='table'){
   if(!array(b.columns,12)||!b.columns.length||b.columns.some(v=>!text(v,300))||!array(b.rows,200)||b.rows.some(r=>!array(r,12)||r.length!==(b.columns as unknown[]).length||r.some(v=>!text(v,3000)&&!finite(v))))throw new Error('Некорректная таблица');
  }
  if(b.type==='chart'){
   if(!['line','bar','pie'].includes(String(b.kind))||!text(b.title,200)||!text(b.unit,40)||!array(b.points,100)||!b.points.length||b.points.some(p=>!object(p)||!text(p.label,160)||!finite(p.value)||b.kind==='pie'&&p.value<0||Object.keys(p).some(k=>!['label','value'].includes(k)))||!array(b.sourceIds,20)||b.sourceIds.some(id=>typeof id!=='string'||!sources.includes(id)))throw new Error('Некорректные данные графика');
  }
  if(b.type==='timeline'&&(!array(b.items,60)||b.items.some(i=>!object(i)||!text(i.date,100)||!text(i.text,3000)||Object.keys(i).some(k=>!['date','text'].includes(k)))))throw new Error('Некорректная шкала');
 }
 return raw as unknown as ResponseDocument;
}

/** Add reading breaks to a single large prose block while preserving every
 * word. Explicit Markdown, tables, lists and code are left exactly as authored. */
function readableParagraphs(value:string):string{
 if(value.length<480||/\n|```|^\s{0,3}(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|\|)/mu.test(value))return value;
 const sentences=value.trim().split(/(?<=[.!?…])\s+(?=[\p{Lu}\d“«])/u);
 if(sentences.length<4)return value;
 const paragraphs:string[]=[];
 for(let i=0;i<sentences.length;i+=2)paragraphs.push(sentences.slice(i,i+2).join(' '));
 return paragraphs.join('\n\n');
}
function invalidBlockFallback(id:string,raw:string,error:unknown):ResponseBlock[]{
 const detail=error instanceof Error?error.message:'Неизвестная ошибка проверки блока';
 const explanation=/числа графика/i.test(detail)?'Значения графика не совпали с данными, поэтому график скрыт.':/материал отсутствует/i.test(detail)?'В блоке указано изображение или вложение, которого нет среди материалов чата.':/верси/i.test(detail)?'Формат блока не поддерживается этой версией приложения.':'Структурированный блок не прошёл проверку. Текст вокруг него и прочие части ответа сохранены.';
 const clipped=raw.slice(0,18000)+(raw.length>18000?'\n\n[Исходный блок сокращён; полный текст остаётся в сообщении истории.]':'');
 return [
  {id:id+'-notice',type:'markdown',text:`⚠️ ${explanation} Исходный блок сохранён в раскрывающемся разделе ниже.`},
  {id:id+'-details',type:'details',title:'Исходный блок и причина ошибки',text:`Причина: ${detail}\n\n\`\`\`text\n${clipped}\n\`\`\``},
 ];
}

/** Markdown remains the wire format and history source of truth. Structured
 * fences carry their own version, so legacy history needs no destructive migration.
 * Closed Markdown sections keep their IDs while only the streaming tail grows. */
export function assembleResponse(content:string,assets:ResponseAsset[]=[],sources:string[]=[],messageIndex=0,data?:ResponseData):ResponseDocument {
 const blocks:ResponseBlock[]=[];let offset=0;
 const ui=extractUIBlocks(content,messageIndex);
 const spans:{start:number;end:number;blocks:ResponseBlock[]}[]=[];
 // A fence inside ordinary code is data, never an executable instruction.
 const fences=/^(`{3,}|~{3,})([^\n]*)\r?\n/gm;let match:RegExpExecArray|null;
 while((match=fences.exec(content))){const marker=match[1];const bodyStart=fences.lastIndex;const closing=new RegExp('^'+marker[0]+'{'+marker.length+',}[ \\t]*\\r?$','gm');closing.lastIndex=bodyStart;const end=closing.exec(content);if(!end)break;fences.lastIndex=end.index+end[0].length;
  if(match[2].trim()==='dabsteb-ui'){const block=ui.find(b=>b.start===match!.index);if(block)spans.push({start:block.start,end:block.end,blocks:[{id:block.id,type:'interactive',block}]});else spans.push({start:match.index,end:fences.lastIndex,blocks:invalidBlockFallback('ui-error:'+match.index,content.slice(bodyStart,end.index),'Блок не прошёл проверку и не был запущен.')});continue;}
  if(match[2].trim()!=='dabsteb-response'||end.index-bodyStart>100000)continue;
  try{const doc=validateResponseDocument(JSON.parse(content.slice(bodyStart,end.index)),assets,sources);
   if(data)for(const block of doc.blocks)if(block.type==='chart'){const values=responseNumbers(block.sourceIds.length?data.evidence.filter(e=>block.sourceIds.includes(e.url)).map(e=>e.text):data.provided);if(block.points.some(p=>!values.has(p.value)))throw new Error('Числа графика не найдены в указанных данных');}
   spans.push({start:match.index,end:fences.lastIndex,blocks:doc.blocks.map(b=>({...b,id:`response:${match!.index}:${b.id}`}))});}catch(error){spans.push({start:match.index,end:fences.lastIndex,blocks:invalidBlockFallback('response-error:'+match.index,content.slice(bodyStart,end.index),error)});}
 }
 const markdown=(s:string,start:number)=>{
  if(!s)return;let cursor=0,fence='';const hasReferences=/^\[[^\]]+\]:/m.test(s);
  const lines=s.matchAll(/^.*(?:\n|$)/gm);
  for(const line of lines){const marker=line[0].match(/^(`{3,}|~{3,})/);if(marker){if(!fence)fence=marker[1];else if(marker[1][0]===fence[0]&&marker[1].length>=fence.length)fence='';}
   if(!fence&&!hasReferences&&/^#{1,6} /.test(line[0])&&line.index!>cursor){blocks.push({id:'md:'+(start+cursor),type:'markdown',text:s.slice(cursor,line.index)});cursor=line.index!;}
  }
  if(cursor<s.length)blocks.push({id:'md:'+(start+cursor),type:'markdown',text:readableParagraphs(s.slice(cursor))});
 };
 for(const span of spans.sort((a,b)=>a.start-b.start)){if(span.start<offset)continue;markdown(content.slice(offset,span.start),offset);blocks.push(...span.blocks);offset=span.end;}
 markdown(content.slice(offset),offset);
 return {schemaVersion:1,blocks};
}

export function responseStructurePrompt(question:string):string {
 if(!/график|диаграмм|chart|plot|timeline|временн.{0,10}шкал/iu.test(question))return '';
 return 'Для графика по имеющимся числам используй отдельный Markdown-блок ТОЧНО такого формата:\n```dabsteb-response\n{"schemaVersion":1,"blocks":[{"id":"chart1","type":"chart","kind":"bar","title":"Название","unit":"единица","points":[{"label":"Название","value":1}],"sourceIds":[]}]}\n```\nВнутри блока ровно один JSON-объект, никаких дополнительных объектов или пояснений. Язык блока dabsteb-response, не json. Пояснения пиши обычным текстом до/после блока. kind: bar|line|pie. Значения бери только из данных пользователя или проверенных источников; пример 1 не является данными. Без чисел дай текст. sourceIds — URL использованных источников; [] только для пользовательских данных. Не создавай JSON для обычного ответа.';
}
