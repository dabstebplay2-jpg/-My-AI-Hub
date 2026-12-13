import type {ResearchReport} from './types';
const literal=(value:string)=>value.replaceAll('<','‹').replaceAll('>','›').replace(/[\\`*_[\]]/g,char=>'\\'+char).replaceAll('|','/').trim();
export function groundedFactsAnswer(report:ResearchReport):string|null{
  if(report.plan.kind!=='facts')return null;
  const read=report.sources.filter(source=>source.readStatus==='read');
  const lines=[read.length?'Ниже — сведения из фактически прочитанных материалов. Фрагменты приведены с привязкой к источникам; недостающие данные не дополнялись по памяти модели.':'**Полный текст страниц получить не удалось.** Доступны поисковые анонсы и найденные медиа, поэтому подтверждённую подробную справку по ним составить нельзя. Сниппеты ниже — сообщения поисковых сервисов, а не независимо проверенные факты.'];
  for(const source of read.slice(0,6)){
    const facts=report.evidence.filter(fact=>fact.sourceId===source.id&&fact.kind==='excerpt').slice(0,2);if(!facts.length)continue;
    lines.push(`### ${literal(source.title)}\n\n${source.quality==='primary'?'Материал на домене первичного источника.':'Сторонний материал или сообщество; это не официальное подтверждение.'}\n\n${facts.map(fact=>literal(fact.text.slice(0,750))).join('\n\n')} [${source.id}](${source.url})`);
  }
  const snippets=report.sources.filter(source=>source.readStatus!=='read').slice(0,read.length?3:6);
  if(snippets.length)lines.push('### Поисковые анонсы — текст страниц не прочитан');
  for(const source of snippets)lines.push(`- **${literal(source.title)}** — ${literal(source.snippet.slice(0,400))} [${source.id}](${source.url}). ${source.quality==='primary'?'Страница на домене первичного источника; её текст не проверен.':'Сторонний материал или сообщество; официальность не подтверждена.'}`);
  if(report.images.length||report.videos.length)lines.push(`Во вкладках исследования доступны реальные найденные изображения (${report.images.length}) и видеоматериалы (${report.videos.length}). Официальность видеоматериала отмечается только при подтверждённой связи с публикацией на официальном сайте.`);
  if(report.gaps.length)lines.push('### Что осталось неподтверждённым\n\n'+report.gaps.map(gap=>'- '+literal(gap)).join('\n'));
  return lines.join('\n\n');
}
