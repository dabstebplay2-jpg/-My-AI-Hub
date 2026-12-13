import {streamChat,type StreamParams} from '../providers/openai-compatible';
import type {ResearchReport} from './types';
import {faithfulTranslation} from './translation';
const features=[{name:'API и интеграция',pattern:/\bAPI\b|OpenAI|endpoint|REST|MCP|интеграц/i},{name:'Интерфейс и работа с моделями',pattern:/GUI|interface|desktop|command.line|CLI|download|pull|management|интерфейс|скачив|модел[ья]ми/i},{name:'Возможности и ограничения',pattern:/tool.call|multimodal|vision|image|GGUF|GPU|CUDA|ROCm|Vulkan|Metal|hardware|limitation|requirement|огранич|памят/i}];
function readableFragments(value:string):string[]{
  let fenced=false;
  return value.split('\n').flatMap(line=>{
    if(/^\s*```/.test(line)){fenced=!fenced;return [];}
    if(fenced||/^\s*</.test(line)||/Repository navigation|Last commit|File metadata|More file actions|maintainer PRs|\.pre-commit|convert_hf_to|Single.header|license|server\.log|\|\s*--|curl |sudo |powershell|\$env:|Authorization:|install\.sh/i.test(line))return [];
    const clean=line.replace(/<[^>]*>/gs,' ').replace(/\[#[^\]]*\]/g,'').replace(/!\[[^\]]*\]\([^)]*\)/g,'').replace(/\[([^\]]+)\]\([^)]*\)/g,'$1').replace(/\s+/g,' ').trim();
    return clean.split(/(?<=[.!?])\s+/u).filter(text=>text.length>35&&text.length<700&&!/[<>]|(?:title|description|className|icon)=|--[a-z-]+|(?:\w+\.(?:cpp|py|yaml|sh)\s+){2}/i.test(text));
  });
}
export function comparisonCells(report:ResearchReport){
  return report.plan.entities.flatMap((entity,entityIndex)=>{
    const key=entity.toLowerCase().replace(/\s+/g,'');
    const matching=report.sources.filter(source=>(source.title+' '+source.url+' '+source.snippet).toLowerCase().replace(/\s+/g,'').includes(key));
    const primary=matching.filter(source=>source.quality==='primary'&&source.readStatus==='read'&&!source.url.includes('/issues/'));
    const read=matching.filter(source=>source.readStatus==='read');const allowed=primary.length?primary:read.length?read:matching;
    return features.map((feature,featureIndex)=>{
      const sectionFacts=report.documents.flatMap(document=>{const source=allowed.find(source=>source.url===(document.requestedUrl||document.url));if(!source)return [];return [...(document.sections||[]).flatMap(section=>readableFragments(section.text)),...readableFragments(document.text)].map(text=>({sourceId:source.id,url:source.url,text,kind:'excerpt' as const}));});
      const evidence=report.evidence.flatMap(fact=>readableFragments(fact.text).map(text=>({...fact,text})));
      const score=(text:string)=>{
        const preferred=featureIndex===0?/OpenAI.compatible|OpenAI.like|REST API|API endpoint|API server|HTTP API/gi:featureIndex===1?/chat interface|GUI|desktop|model management|local models|download.{0,20}models/gi:/supports? running|CPU\+GPU|multimodal|GGUF|tool.call|CUDA|Vulkan|Metal|dedicated VRAM|RAM recommended/gi;
        return (text.match(preferred)||[]).length*10+Number(feature.pattern.test(text.slice(0,250)));
      };
      const found=[...sectionFacts,...evidence].filter(fact=>allowed.some(source=>source.id===fact.sourceId)&&feature.pattern.test(fact.text)&&fact.kind==='excerpt').sort((a,b)=>score(b.text)-score(a.text));
      const fact=found[0];let excerpt='';if(fact){const sentences=fact.text.split(/(?<=[.!?])\s+|\n/u).map(text=>text.trim()).filter(text=>text.length>25&&text.length<800);excerpt=(sentences.find(text=>feature.pattern.test(text))||fact.text).slice(0,350);}
      return {id:`e${entityIndex}f${featureIndex}`,entity,feature:feature.name,excerpt,sourceId:fact?.sourceId,url:fact?.url};
    });
  });
}
export async function groundedComparisonAnswer(report:ResearchReport,model?:Omit<StreamParams,'messages'>):Promise<string|null>{
  if(report.plan.kind!=='comparison'||report.plan.entities.length<2)return null;
  const cells=comparisonCells(report);const translations=new Map<string,string>();
  if(model){try{
    let text='';const signal=model.signal?AbortSignal.any([model.signal,AbortSignal.timeout(35000)]):AbortSignal.timeout(35000);
    for await(const chunk of streamChat({...model,signal,simpleTask:true,temperature:0.1,maxOutputTokens:3072,reasoning:model.reasoning?{...model.reasoning,choice:'auto'}:undefined,messages:[
      {role:'system',content:'TRANSLATE_COMPARISON_EVIDENCE. Return ONLY JSON {"cells":[{"id":"...","translation":"..."}]}. Translate each provided source excerpt into Russian literally, at most 180 characters each. Do not add facts, numbers, requirements, programming languages, performance estimates or unsupported negative claims. Do not use background knowledge. Keep API names exact. Only known cell IDs. Do not write a conclusion or commands.'},
      {role:'user',content:JSON.stringify(cells.filter(cell=>cell.excerpt).map(cell=>({id:cell.id,excerpt:cell.excerpt})))},
    ]})){if(chunk.type==='content')text+=chunk.text;if(text.length>14000)throw new Error('Перевод слишком большой');}
    const data=JSON.parse(text.replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));
    if(Array.isArray(data.cells))for(const row of data.cells){const original=cells.find(cell=>cell.id===row?.id);if(!original||!faithfulTranslation(original.excerpt,row.translation,700))continue;translations.set(original.id,row.translation);}
  }catch{model.signal?.throwIfAborted();}}
  const escape=(value:string)=>value.replaceAll('|','/').replace(/\s+/g,' ').replace(/[\\`*_[\]]/g,char=>'\\'+char).replaceAll('<','‹');
  const lines=['Сравнение составлено по **прочитанным фрагментам источников**. При наличии официальной документации использованы её сведения. Отсутствие информации в найденном фрагменте не означает отсутствия функции.',
    '| Критерий | '+report.plan.entities.map(escape).join(' | ')+' |','|---|'+report.plan.entities.map(()=>'---|').join('')];
  for(const feature of features){const values=report.plan.entities.map(entity=>{const cell=cells.find(cell=>cell.entity===entity&&cell.feature===feature.name)!;return cell.excerpt?`${escape(translations.get(cell.id)||cell.excerpt)} [${cell.sourceId}](${cell.url})`:'Не установлено по прочитанным материалам.';});lines.push(`| ${feature.name} | ${values.join(' | ')} |`);}
  return lines[0]+'\n\n'+lines.slice(1).join('\n')+'\n\n**Скорость и расход памяти не ранжировались:** для такого вывода нужны сопоставимые измерения на одинаковых модели, квантовании и оборудовании. Примеры установки, неподтверждённые требования к языкам программирования и произвольные числа не добавлялись. Полные источники и их ограничения доступны в панели исследования.';
}
