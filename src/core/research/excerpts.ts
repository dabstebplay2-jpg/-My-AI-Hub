const words=(value:string)=>value.toLowerCase().match(/[\p{L}\d_.-]{3,}/gu)||[];
const ignore=new Set(['официальной','документации','проверь','поддержку','поддерживает','какие','которые','пожалуйста','нужно','information','official','documentation','please','check']);
export function requestedFacets(question:string):{name:string;pattern:RegExp}[]{
  const facets:{name:string;pattern:RegExp}[]=[];
  if(/function.?call|tool.?call|инструмент|функци/iu.test(question))facets.push({name:'Function Calling',pattern:/tool.?call|function.?call|tool use|tools\s*[:=]|инструмент/iu});
  if(/\bapi\b|endpoint|сервер/iu.test(question))facets.push({name:'HTTP API',pattern:/\/(?:v1|api)\/|\b(?:REST|HTTP)\s+API\b|\bendpoints?\b|http.{0,15}server|OpenAI.{0,25}compatib/iu});
  return facets;
}
export function relevantExcerpts(text:string,question:string,limit:number):string{
  if(text.length<=limit)return text;
  const terms=[...new Set(words(question).filter(word=>!ignore.has(word)))];
  if(/function.?call|tool.?call|tool use|инструмент|функци/iu.test(question))terms.push('tool','function','calling','support','native','json');
  if(/\bapi\b|интеграц|сервер|endpoint/iu.test(question))terms.push('api','endpoint','server','openai','compatib','http','rest');
  const blocks=text.split(/\n\s*\n|(?<=[.!?])\s+(?=[А-ЯA-Z])/u).flatMap(block=>block.match(/[\s\S]{1,1600}/g)||[]).map((value,index)=>({value:value.trim(),index})).filter(block=>block.value.length>15);
  const facets=requestedFacets(question);
  const score=(value:string)=>{const lower=value.toLowerCase();return terms.reduce((total,term)=>total+Number(lower.includes(term)),0)+facets.filter(facet=>facet.pattern.test(value)).length*4+Number(/https?:\/\/|\[[\d]+\]|^#{1,4}\s/.test(value));};
  const ranked=blocks.map(block=>({...block,score:score(block.value)})).sort((a,b)=>b.score-a.score||a.index-b.index);
  const chosen=new Map<number,string>();let remaining=Math.max(0,limit-120);
  // Small metadata prefix retains the URL, title, status and extraction warnings.
  const first=blocks[0];if(first){const prefix=first.value.slice(0,Math.min(400,remaining));chosen.set(first.index,prefix);remaining-=prefix.length+2;}
  for(const block of ranked){if(chosen.has(block.index)||remaining<70)continue;const excerpt=block.value.slice(0,remaining);chosen.set(block.index,excerpt);remaining-=excerpt.length+2;}
  return [...chosen].sort(([a],[b])=>a-b).map(([,value])=>value).join('\n\n')+'\n[Релевантные выдержки; полный материал не передан модели.]';
}
