/** A requested subject is separate from its game/product domain. Spelling
 * candidates are not proof that two entities are the same. */
export interface EntityTarget {name:string;aliases:string[];kind:'character'|'entity';domain?:string;domainInferred?:boolean}
export interface TargetMatch {status:'matched'|'mention'|'mismatch';reason:string;alias?:string}
const token=(s:string)=>s.normalize('NFKC').toLocaleLowerCase().replace(/ё/g,'е');
const escape=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
export function containsName(text:string,names:string[]):boolean{return names.some(n=>n.length>1&&new RegExp('(?:^|[^\\p{L}\\d])'+escape(token(n)).replace(/\s+/g,'[\\s★☆·-]+')+'(?=$|[^\\p{L}\\d])','iu').test(token(text)));}
export function nameAliases(name:string):string[]{
  const clean=name.replace(/^[«"']|[»"']$/g,'').trim();const forms=[clean];
  if(/[а-яё]/iu.test(clean)&&!clean.includes(' ')){
    if(/[ауеы]$/iu.test(clean)){const root=clean.slice(0,-1);forms.push(...['а','у','е','ы','ой','ою'].map(end=>root+end));}
    else if(/[бвгджзклмнпрстфхцчшщ]$/iu.test(clean))forms.push(clean+'а',clean+'у',clean+'ом',clean+'е');
  }
  const translit:Record<string,string>={'а':'a','б':'b','в':'v','г':'g','д':'d','е':'e','ё':'yo','ж':'zh','з':'z','и':'i','й':'y','к':'k','л':'l','м':'m','н':'n','о':'o','п':'p','р':'r','с':'s','т':'t','у':'u','ф':'f','х':'kh','ц':'ts','ч':'ch','ш':'sh','щ':'shch','ъ':'','ы':'y','ь':'','э':'e','ю':'yu','я':'ya'};
  // Case endings help match Russian text; they are not independent English
  // aliases. Transliterate the supplied/base spelling, not every inflection.
  const bases=[clean,...(/[уеы]$/iu.test(clean)?[clean.slice(0,-1)+'а']:[])];
  for(const form of bases)if(/[а-яё]/iu.test(form)){const latin=[...form.toLowerCase()].map(c=>translit[c]??c).join('');forms.push(latin,latin.replace(/kh/g,'h'));if(form.length>5)forms.push(latin.replace(/kh/g,'ch'));}
  return [...new Set(forms.map(s=>s.trim()).filter(Boolean))].slice(0,30);
}
export const identityCorrection=(text:string)=>/^(?:я\s+)?(?:имею?\s+в\s+виду|имел[аи]?\s+в\s+виду|речь\s+(?:ид[её]т|шла)\s+о|i mean|i meant)|^(?:нет[,\s]+)?(?:именно|из\s+(?:хср|hsr|genshin))/iu.test(text.trim());
export function domainHint(text:string):{domain?:string;inferred?:boolean}{
  text=text.replace(/(?:\bnot\b|не\s+из|не)\s+(?:an?\s+)?[^\n,.!?;]{0,45}/giu,' ');
  const hsr=/honkai|хонкай|star[\s:-]*rail|\bhsr\b|хср/iu.test(text),genshin=/genshin|генш[ие]н/iu.test(text);
  if(hsr!==genshin)return {domain:hsr?'Honkai Star Rail':'Genshin Impact',inferred:false};
  if(!hsr&&!genshin&&/(?:светов[а-яё]*\s+)?конус[а-яё]*|light cones?/iu.test(text))return {domain:'Honkai Star Rail',inferred:true};
  return {};
}
export function extractTarget(text:string,previous?:EntityTarget,known:{name:string;aliases:string[];domain?:string}[]=[]):EntityTarget|undefined{
  const separator=text.lastIndexOf('; уточнение: ');if(separator>=0){const before=extractTarget(text.slice(0,separator),previous,known);return extractTarget(text.slice(separator+13),before,known)||before;}
  const correction=identityCorrection(text),hint=domainHint(text);
  // Prefer an explicit request relation over incidental nouns in later instructions.
  // Every candidate must be meaningful; rejecting one must not discard the others.
  const candidates=[
    text.match(/(?:гайд\s+(?:на|по)|сборк[ауеи]\s+(?:для\s+)?|(?:про|об?|по)\s+)[«"']?([\p{L}][\p{L}\d'’_.-]*)\s+(?:из|в|для)\s+/iu),
    text.match(/(?:продукт[а-яё]*|технологи[а-яё]*|приложени[а-яё]*|библиотек[а-яё]*|product|library|framework)\s+[«"']([^»"']{2,80})[»"']/iu),
    ...text.matchAll(/(?:персонаж[а-яё]*|геро[йяюе]|character(?:\s+named)?)\s+(?:по\s+имени\s+)?[«"']?([\p{L}][\p{L}\d'’_.-]*)/giu),
    text.match(/(?:продукт[а-яё]*|технологи[а-яё]*|приложени[а-яё]*|библиотек[а-яё]*|product|library|framework)\s+([\p{L}][\p{L}\d'’_.-]*)/iu),
    text.match(/(?:имею?\s+в\s+виду|i mean)\s+[«"']?([\p{L}][\p{L}\d'’_.-]*)/iu),
  ];
  const marker=candidates.find(candidate=>candidate&&candidate[1].replace(/[.]+$/u,'').length>1&&!/^(?:с|со|и|из|в|во|на|для|the|with|from|of|как|какие|котор[а-яё]*|нуж[а-яё]*|игр[а-яё]*|сбор[а-яё]*|команд[а-яё]*|информац[а-яё]*|вс[её]|актуальн[а-яё]*)$/iu.test(candidate[1]));
  let name=marker?.[1].replace(/[.]+$/u,'');
  if(name&&marker&&!name.includes(' ')){const start=marker.index!+marker[0].lastIndexOf(name);const phrase=text.slice(start).match(/^[A-ZА-ЯЁ][A-Za-zА-Яа-яЁё\d_.-]*(?:\s+[A-ZА-ЯЁ][A-Za-zА-Яа-яЁё\d_.-]*){0,2}/u)?.[0];if(phrase)name=phrase;}
  if(name)name=name.replace(/[.]+$/u,'');
  const catalog=known.find(e=>e.domain&&(!name||containsName(name,[e.name,...e.aliases])));
  if(!name&&catalog)name=catalog.name;
  if(!name)name=text.match(/(?:^|[^\p{L}\d])([\p{L}][\p{L}\d'’_.-]*)\s+из\s+(?:Genshin|генш|Honkai|хср|HSR)/iu)?.[1];
  if(correction&&previous&&(!name||containsName(name,previous.aliases)))return {...previous,domain:hint.domain||previous.domain,domainInferred:hint.domain?hint.inferred:previous.domainInferred};
  if(!name)return correction?previous:undefined;
  return {name:catalog?.name||name,aliases:[...new Set([...nameAliases(name),...(catalog?[catalog.name,...catalog.aliases]:[])])],kind:/персонаж|геро|character/iu.test(text)||hint.domain||catalog?.domain?'character':'entity',domain:hint.domain||catalog?.domain||(correction?previous?.domain:undefined),domainInferred:hint.inferred};
}
export function matchTarget(target:EntityTarget,source:{title?:string;url:string;snippet?:string},document?:{title:string;text:string;headings?:string[]}):TargetMatch{
  const title=document?.title||source.title||'';let path='';try{path=decodeURIComponent(new URL(source.url).pathname).replace(/[-_/]/g,' ');}catch{/* Caller validates URLs. */}
  const ownName=containsName(title,target.aliases)||containsName(path,target.aliases);
  if(/fan[- ]?made|fan concept|fanon|фанатск.{0,15}концепт|фанон|выдуманн.{0,15}персонаж/iu.test(title+' '+(document?.text.slice(0,1200)||'')))return {status:'mention',reason:'Материал обозначен как фанатский концепт, а не подтверждённые сведения о сущности.'};
  const headingHint=domainHint(title+' '+path);
  const hint=headingHint.domain?headingHint:domainHint(title+' '+path+' '+(document?.text.slice(0,3500)||source.snippet||''));
  if(target.domain&&hint.domain&&hint.domain!==target.domain)return {status:'mismatch',reason:'Источник относится к другому контексту: '+hint.domain};
  if(!ownName)return {status:containsName((source.snippet||'')+' '+(document?.text||''),target.aliases)?'mention':'mismatch',reason:'Нужное имя не является темой заголовка или адреса страницы.'};
  if(document&&!containsName(document.text.slice(0,9000),target.aliases))return {status:'mismatch',reason:'Прочитанный текст не подтверждает имя из заголовка.'};
  if(target.domain&&!hint.domain)return {status:'mention',reason:'Связь с нужной игрой/продуктом не установлена.'};
  return {status:'matched',reason:document?'Имя и контекст подтверждаются заголовком и прочитанным текстом.':'Совпадение имени и контекста в метаданных; требуется чтение.',alias:target.aliases.find(a=>containsName(title+' '+path,[a]))};
}
