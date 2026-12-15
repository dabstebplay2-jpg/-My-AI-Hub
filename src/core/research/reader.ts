import {parse} from 'parse5';
import {fetchPublic,publicUrl,type PublicFetcher} from './public-network';
import type {WebDocument} from './types';

interface HtmlNode {tagName?:string;nodeName:string;value?:string;attrs?:{name:string;value:string}[];childNodes?:HtmlNode[]}
const attr=(node:HtmlNode,key:string)=>node.attrs?.find(item=>item.name===key)?.value||'';
const walk=(node:HtmlNode):HtmlNode[]=>[node,...(node.childNodes||[]).flatMap(walk)];
const OMIT=new Set(['script','style','nav','footer','aside','form','button','iframe','noscript','svg','template','dialog']);
function omitted(node:HtmlNode):boolean{return OMIT.has(node.tagName||'')||/\b(?:advert|advertisement|ads|cookie-banner|sponsored|related-posts|share-buttons|toc|table-of-contents)\b/i.test(attr(node,'class')+' '+attr(node,'id'));}
const readableWalk=(node:HtmlNode):HtmlNode[]=>omitted(node)?[]:[node,...(node.childNodes||[]).flatMap(readableWalk)];
function text(node:HtmlNode):string {
  if(omitted(node))return '';
  if(node.nodeName==='#text')return node.value||'';
  return (node.childNodes||[]).map(child=>text(child)+(/^(?:p|h[1-6]|li|tr|br|section|div)$/.test(child.tagName||'')?'\n':' ')).join('').replace(/[ \t]+/g,' ').replace(/\n[ \t]+/g,'\n');
}
const normalized=(value:string)=>value.replace(/\s+/g,' ').trim();
const tableText=(table:HtmlNode)=>walk(table).filter(node=>node.tagName==='tr').slice(0,80).map(row=>(row.childNodes||[]).filter(node=>['td','th'].includes(node.tagName||'')).map(node=>normalized(text(node)).replaceAll('|','/')).join(' | ')).filter(Boolean).join('\n');
export function extractHtml(html:string,url:string):WebDocument {
  // parse5 is a pure parser: unlike a browser DOM it never downloads <img>,
  // iframe, CSS or script resources from untrusted documents.
  const root=parse(html) as unknown as HtmlNode;const nodes=walk(root);
  const meta=(name:string)=>attr(nodes.find(node=>node.tagName==='meta'&&(attr(node,'property')===name||attr(node,'name')===name))||{nodeName:''},'content');
  const ld:Record<string,unknown>[]=[];
  for(const node of nodes.filter(node=>node.tagName==='script'&&attr(node,'type')==='application/ld+json')){
    try{const raw=JSON.parse((node.childNodes||[]).map(child=>child.value||'').join(''));const items=Array.isArray(raw)?raw:raw['@graph']||[raw];ld.push(...items.filter((item:unknown)=>item&&typeof item==='object'));}catch{/* Invalid metadata does not make article text executable. */}
  }
  const article=ld.find(item=>/Article|NewsArticle|BlogPosting/.test(String(item['@type'])));
  const articles=nodes.filter(node=>node.tagName==='article');
  const container=(articles.length===1&&text(articles[0]).length>400?articles[0]:undefined)||nodes.find(node=>node.tagName==='main')||nodes.find(node=>node.tagName==='body')||root;
  const content=text(container).trim().replace(/\n{3,}/g,'\n\n').slice(0,120000);
  const readable=readableWalk(container);const headingNodes=readable.filter(node=>/^h[1-4]$/.test(node.tagName||''));
  const sections:{title:string;text:string}[]=[];let current:{title:string;text:string}|undefined;const tableChildren=new Set<HtmlNode>();
  for(const node of readable){if(tableChildren.has(node))continue;if(/^h[1-4]$/.test(node.tagName||'')){current={title:normalized(text(node)),text:''};sections.push(current);}else if(current&&node.tagName==='table'){current.text=(current.text+'\n[Таблица]\n'+tableText(node)).slice(0,8000);for(const child of walk(node).slice(1))tableChildren.add(child);}else if(current&&(node.tagName==='p'||node.tagName==='li'&&!walk(node).some(child=>child!==node&&child.tagName==='p')||node.tagName==='div'&&!walk(node).some(child=>child!==node&&/^(?:p|li|div|section|h[1-4])$/.test(child.tagName||'')))){const value=normalized(text(node));if(value.length>15)current.text=(current.text+' '+value).trim().slice(0,8000);}}
  const title=normalized(meta('og:title')||String(article?.headline||'')||text(nodes.find(node=>node.tagName==='title')||headingNodes[0]||container)).slice(0,400);
  const metadataDate=meta('article:published_time')||meta('datePublished')||String(article?.datePublished||'');
  // The first <time> in a multi-article digest is not the date of every story.
  const articleTime=articles.length===1?attr(walk(articles[0]).find(node=>node.tagName==='time')||{nodeName:''},'datetime'):'';
  const publishedAt=metadataDate||articleTime||undefined;
  const updatedAt=meta('article:modified_time')||String(article?.dateModified||'')||undefined;
  const about=article?.about;const eventDate=about&&typeof about==='object'&&'startDate' in about&&typeof about.startDate==='string'?about.startDate:undefined;
  const authorData=article?.author;const author=meta('author')||(typeof authorData==='string'?authorData:authorData&&typeof authorData==='object'?String((authorData as {name?:unknown}).name||''):'')||undefined;
  const tables=walk(container).filter(node=>node.tagName==='table').slice(0,15).map(tableText);
  const next=nodes.find(node=>node.tagName==='a'&&(attr(node,'rel').split(' ').includes('next')||/^(?:следующая|далее|next)(?:\s|$)/i.test(normalized(text(node)))));
  const absolute=(value:string)=>{if(!value.trim())return;try{return publicUrl(new URL(value,url).href)||undefined;}catch{return undefined;}};
  const articleLinks=[...new Map(readable.filter(node=>node.tagName==='a').flatMap(node=>{
    const target=absolute(attr(node,'href')),label=normalized(text(node));
    if(!target||target.replace(/\/$/,'')===url.replace(/\/$/,'')||label.length<28||label.length>400)return [];
    return [[target,{url:target,title:label}] as const];
  })).values()].slice(0,60);
  const videos=[...ld.filter(item=>item['@type']==='VideoObject').map(item=>({url:absolute(String(item.contentUrl||item.embedUrl||'')),title:String(item.name||title)})),...nodes.filter(node=>node.tagName==='iframe').map(node=>({url:absolute(attr(node,'src')),title:attr(node,'title')||title}))].filter((item):item is {url:string;title:string}=>!!item.url&&/^(?:www\.)?(?:youtube\.com|youtube-nocookie\.com|youtu\.be|player\.vimeo\.com|vimeo\.com|rutube\.ru)$/.test(new URL(item.url).hostname));
  const blocked=/captcha|verify you are human|access denied|доступ ограничен|проверка безопасности/i.test(title+' '+content.slice(0,500))&&content.length<2500;
  const collection=ld.some(item=>/CollectionPage/.test(String(item['@type'])))||!article&&readable.filter(node=>node.tagName==='article').length>1;
  return {url,title:title||new URL(url).hostname,text:content,headings:headingNodes.map(node=>normalized(text(node))).filter(Boolean).slice(0,100),sections:sections.slice(0,150),author,publishedAt,updatedAt,eventDate,collection,dateSource:metadataDate?'article-metadata':articleTime?'article-time':'unknown',dateConfidence:publishedAt?'high':'unknown',retrievedAt:new Date().toISOString(),tables,next:next?absolute(attr(next,'href')):undefined,pages:1,status:content.length>=50&&!blocked?'read':'unavailable',...(content.length<50||blocked?{error:blocked?'Сайт требует проверку доступа. Обход не выполняется.':'Недостаточно текста. Страница может требовать JavaScript; браузерный рендерер не подключён.'}:{}),image:absolute(meta('og:image')),videos,articleLinks};
}

export async function readPublicPage(url:string,options:{signal?:AbortSignal;pages?:number;fetcher?:PublicFetcher}={}):Promise<WebDocument>{
  if(!publicUrl(url))throw new Error('Непубличный или неподдерживаемый URL.');
  const fetcher=options.fetcher||fetchPublic;options.signal?.throwIfAborted();
  const data=await fetcher(url,'document',options.signal);options.signal?.throwIfAborted();
  if(data.mime==='application/pdf'){
    const pdfjs=await import('pdfjs-dist');pdfjs.GlobalWorkerOptions.workerSrc=new URL('pdfjs-dist/build/pdf.worker.min.mjs',import.meta.url).toString();
    const task=pdfjs.getDocument({data:data.bytes});const abort=()=>{void task.destroy();};options.signal?.addEventListener('abort',abort,{once:true});
    try{
      const pdf=await task.promise;let text='';let pages=0;const info=await pdf.getMetadata().catch(()=>null);
      let extracted=0;
      for(let page=1;page<=Math.min(pdf.numPages,60)&&text.length<120000;page++){
        options.signal?.throwIfAborted();
        const content=await(await pdf.getPage(page)).getTextContent();
        const body=normalized(content.items.map(item=>'str'in item?item.str:'').join(' '));
        if(body){
          extracted+=body.length;
          text+=`\n[Страница ${page}]\n`+body;
        }
        pages++;
      }
      const metadata=info?.info as {Title?:string;Author?:string}|undefined;
      return {url:data.url,title:metadata?.Title||new URL(data.url).pathname.split('/').pop()||'PDF',author:metadata?.Author,text:text.slice(0,120000),headings:[],tables:[],retrievedAt:new Date().toISOString(),pages,status:extracted>80?'read':'unavailable',...(extracted<=80?{error:extracted?'В PDF недостаточно извлекаемого текста.':'PDF не содержит извлекаемого текста. OCR не подключён.'}:{})};
    }finally{options.signal?.removeEventListener('abort',abort);await task.destroy();}
  }
  if(/wordprocessingml|spreadsheetml/.test(data.mime)){
    const {parseFile}=await import('../fileParser');const name=data.mime.includes('word')?'document.docx':'document.xlsx';
    const file=await parseFile(new File([data.bytes as BlobPart],name,{type:data.mime}));options.signal?.throwIfAborted();
    return {url:data.url,title:name,text:(file.content||'').slice(0,120000),headings:[],tables:[],retrievedAt:new Date().toISOString(),pages:1,status:file.type==='error'?'unavailable':'read',error:file.error};
  }
  const probe=new TextDecoder('utf-8').decode(data.bytes.slice(0,2048));const charset=probe.match(/charset\s*=\s*["']?([\w-]+)/i)?.[1]||'utf-8';
  let raw:string;try{raw=new TextDecoder(charset).decode(data.bytes);}catch{raw=new TextDecoder().decode(data.bytes);}
  if(!/html|xhtml/.test(data.mime)){
    const sections:{title:string;text:string}[]=[];let section:{title:string;text:string}|undefined;let fenced=false;
    if(/markdown|plain/.test(data.mime)&&/\.md(?:$|\?)/i.test(data.url))for(const line of raw.replace(/<[^>]*>/gs,' ').split('\n')){if(/^\s*```/.test(line)){fenced=!fenced;continue;}if(fenced)continue;const heading=line.match(/^#{1,4}\s+(.+)$/);if(heading){section={title:heading[1].trim(),text:''};sections.push(section);}else if(section)section.text=(section.text+' '+line.replace(/!\[[^\]]*\]\([^)]*\)/g,'').replace(/\[([^\]]+)\]\([^)]*\)/g,'$1')).trim().slice(0,8000);}
    return {url:data.url,title:sections[0]?.title||new URL(data.url).pathname.split('/').pop()||'Документ',text:raw.slice(0,120000),headings:sections.map(section=>section.title),sections,tables:[],retrievedAt:new Date().toISOString(),pages:1,status:raw.length>=10?'read':'unavailable'};
  }
  const result=extractHtml(raw,data.url);
  // Public machine-readable representations supplied by documentation hosts;
  // this is not browser rendering or a bypass of 403/CAPTCHA/authentication.
  const location=new URL(data.url);
  let alternate:string|undefined;
  const github=location.hostname==='github.com'&&location.pathname.match(/^\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+\.md)$/);
  if(github)alternate=`https://raw.githubusercontent.com/${github[1]}/${github[2]}/${github[3]}/${github[4]}`;
  else if(result.status==='unavailable'&&result.error?.includes('JavaScript')&&['lmstudio.ai','docs.ollama.com'].includes(location.hostname)&&!location.pathname.endsWith('.md'))alternate=location.origin+location.pathname.replace(/\/$/,'')+'.md';
  if(alternate){try{const document=await readPublicPage(alternate,{...options,pages:1});if(document.status==='read')return document;}catch{options.signal?.throwIfAborted();}}
  const visited=new Set([result.url]);let next=result.next;
  while(next&&result.pages<Math.min(options.pages??1,4)&&result.text.length<120000&&!visited.has(next)&&new URL(next).hostname===new URL(result.url).hostname){
    options.signal?.throwIfAborted();visited.add(next);
    try{const page=await readPublicPage(next,{...options,pages:1});if(page.status!=='read')break;result.text+=`\n\n[Продолжение: ${page.url}]\n${page.text}`;result.text=result.text.slice(0,120000);result.headings.push(...page.headings);result.tables.push(...page.tables);result.pages++;next=page.next;}catch(error){options.signal?.throwIfAborted();result.error='Не удалось прочитать следующую страницу: '+String(error);break;}
  }
  return result;
}
