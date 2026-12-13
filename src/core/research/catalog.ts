import {streamChat,type StreamParams} from '../providers/openai-compatible';
import type {ResearchReport} from './types';
import {faithfulTranslation} from './translation';
export interface ResearchItem {id:string;name:string;excerpt:string;sourceIds:number[];language:'ru'|'en';genre?:string}
const key=(value:string)=>value.toLowerCase().replace(/['’‘"«»]/g,'').replace(/[^\p{L}\d]+/gu,' ').trim();
const generic=/^(?:table of contents|contents|references|sources|bibliography|footnotes|credits|privacy|terms|contact|share|navigation|introduction|conclusion|related|recommended|about|faq|final thoughts|frequently asked|where|what|why|how|the list|the verdict|the honorable|comments|введение|заключение|содержани|комментар|читайте|подпис|вопрос|ответ|топ[- ]?\d|лучшие|популярные|манхва за|авторизац|каталог|фильтр|исключить|собирай карты|filter|november|january|february|march|april|may |june|july|august|september|october|december)/i;
export function researchItems(report:ResearchReport):ResearchItem[]{
  const candidates:{name:string;excerpt:string;sourceId:number;numbered:boolean}[]=[];
  for(const document of report.documents){
    if(document.status!=='read'||/releases|релиз|выпуск|календарь|манхуа|manhua/i.test(document.title))continue;
    const source=report.sources.find(item=>item.url===(document.requestedUrl||document.url));if(!source)continue;
    const sections=document.sections||[];
    for(const [index,section]of sections.entries()){
      const raw=section.title;
      const heading=raw.replace(/\s+/g,' ').trim();const numbered=/^\d+[.)#:—–-]?\s+\D/.test(heading)||/^\d+$/.test(sections[index-1]?.title||'');
      let name=heading.replace(/^\d+(?:[.)#:—–-]\s*|\s+)/,'').replace(/\s*\((?:a\.k\.a\.|and |\d{4}).*$/i,'').replace(/\s*(?:[.·-]\s*)?(?:Том|Книга|Vol\.?|Volume|Book)\s*\d+.*$/i,'').trim();
      if(name.length<4||name.length>130||generic.test(name)||/^\d+$/.test(name)||/\?|best manhwa|манхв.{0,15}(?:читать|года)|комикс.{0,15}рейтинг|RELATED ARTICLES|Entertainment|Comics$/i.test(name))continue;
      const excerpt=section.text.trim().replace(/^(?:genre|жанр)\s*:\s*/i,'');
      if(excerpt.length<45)continue;
      if(/(?:type|category|тип|категория)\s*[:—-]\s*(?:manga\b|manhua\b|манга\b|маньхуа\b)/i.test(excerpt))continue;
      candidates.push({name,excerpt:excerpt.slice(0,1300),sourceId:source.id,numbered});
    }
  }
  const grouped=new Map<string,typeof candidates>();
  for(const candidate of candidates){let groupKey=key(candidate.name);for(const existing of grouped.keys())if(existing.length>12&&groupKey.length>12&&(existing.includes(groupKey)||groupKey.includes(existing))){groupKey=existing;break;}grouped.set(groupKey,[...(grouped.get(groupKey)||[]),candidate]);}
  return [...grouped.values()].filter(items=>items.some(item=>item.numbered)||new Set(items.map(item=>item.sourceId)).size>=2).map((items,index)=>{
    const chosen=[...items].sort((a,b)=>Number(/[а-яё]/i.test(b.excerpt))-Number(/[а-яё]/i.test(a.excerpt))||b.excerpt.length-a.excerpt.length)[0];
    return {id:'item_'+index,name:chosen.name,excerpt:chosen.excerpt,sourceIds:[...new Set(items.map(item=>item.sourceId))],language:/[а-яё]/i.test(chosen.excerpt)?'ru' as const:'en' as const,genre:chosen.excerpt.match(/(?:Genres?|Жанры?)\s*[:—-]\s*([^.;]{3,150})/i)?.[1]};
  }).sort((a,b)=>b.sourceIds.length-a.sourceIds.length).slice(0,report.plan.requestedCount||20);
}
function cell(text:string):string{return text.replaceAll('|','/').replace(/\s+/g,' ').replaceAll('<','‹').replaceAll('>','›').replace(/[\\`*_[\]]/g,char=>'\\'+char).trim();}
export async function groundedCatalogAnswer(report:ResearchReport,model?:Omit<StreamParams,'messages'>):Promise<string|null>{
  if(report.plan.kind!=='ranking'||!report.plan.entities.includes('Korean manhwa'))return null;
  const items=researchItems(report);if(!items.length)return 'Найденных материалов недостаточно для подтверждённой подборки произведений с описаниями. Из прочитанных страниц не удалось извлечь надёжные позиции; недостающие названия и сюжеты не добавлены. '+(report.mode==='fast'?'В Fast Search статьи не читаются. Для подробной подборки используйте Smart или Deep Research.':'Ограничения и доступные материалы перечислены во вкладке «Источники».');
  const translations=new Map<string,string>();
  // The model translates bounded source excerpts only. It cannot invent titles,
  // source links, ranking positions, dates, genres or an unsupported conclusion.
  if(model&&items.some(item=>item.language==='en')){
    try{
      let text='';const signal=model.signal?AbortSignal.any([model.signal,AbortSignal.timeout(45000)]):AbortSignal.timeout(45000);
      for await(const chunk of streamChat({...model,signal,simpleTask:true,temperature:0.1,maxOutputTokens:4096,reasoning:model.reasoning?{...model.reasoning,choice:'auto'}:undefined,messages:[
        {role:'system',content:'TRANSLATE_SOURCE_EXCERPTS. Return ONLY JSON {"items":[{"id":"item_id","translation":"..."}]}. Translate the given excerpts literally into Russian. Do not use your knowledge about a title. Do not invent or correct plot details, endings, genres, dates, numbers, names or popularity claims. Preserve uncertainty and attribution. At most 220 characters per excerpt. Do not rank titles. This is data translation, not tool calling.'},
        {role:'user',content:JSON.stringify(items.filter(item=>item.language==='en').map(item=>({id:item.id,sourceExcerpt:item.excerpt.slice(0,550)})))},
      ]})){if(chunk.type==='content')text+=chunk.text;if(text.length>25000)throw new Error('Перевод слишком большой');}
      const data=JSON.parse(text.replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));
      if(Array.isArray(data.items))for(const row of data.items){const original=items.find(item=>item.id===row?.id);if(!original||!faithfulTranslation(original.excerpt,row.translation,900))continue;translations.set(original.id,row.translation);}
    }catch{model.signal?.throwIfAborted();}
  }
  const wanted=report.plan.requestedCount||items.length;
  const lines=[`По прочитанным материалам удалось подтвердить упоминания **${items.length} произведений**. ${report.plan.asOf?`Запрошенная дата: **${report.plan.asOf}**; материалы без даты не подтверждают актуальность на этот день.`:''}`,
    '**Это подборка источников, а не измеренный рейтинг популярности.** Сопоставимых данных об аудитории для всех произведений нет; места по популярности не присваивались. Позиции ниже служат для навигации. Официальные русские названия и жанры не добавлены там, где прочитанные источники их не подтверждают.',
    items.length<wanted?`Запрошено ${wanted}; недостающие позиции не заполнены догадками.`:''];
  const table=['| № | Название из источника | Что сообщает прочитанный материал | Источники |','|---|---|---|---|'];
  items.forEach((item,index)=>{const excerpt=translations.get(item.id)||item.excerpt.slice(0,600);const citations=item.sourceIds.slice(0,3).map(id=>{const source=report.sources.find(value=>value.id===id)!;return `[${id}](${source.url})`;}).join(', ');table.push(`| ${index+1} | **${cell(item.name)}** | ${item.genre?'Жанр из источника: '+cell(item.genre)+'. ':''}${cell(excerpt)} | ${citations} |`);});
  lines.push(table.join('\n'));
  lines.push('\nОписания ограничены найденными фрагментами; их оригиналы и полный список материалов доступны во вкладке «Источники». Перевод модели, когда он доступен, не является независимой проверкой сюжета. Изображения показаны только при наличии реального URL и исходной страницы.');
  return lines.filter(Boolean).join('\n\n');
}
