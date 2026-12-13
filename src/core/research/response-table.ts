export interface SourceTable {columns:string[];rows:string[][]}
/** Extracted HTML tables already have row boundaries; never reconstruct rows
 * from a flattened paragraph or truncate a cell in the middle of a condition. */
export function parseSourceTable(value:string):SourceTable|null {
 const lines=value.trim().split('\n').filter(Boolean).map(line=>line.split('|').map(c=>c.trim()));
 const columns=lines.shift();if(!columns||columns.length<2||columns.length>12||lines.length>200||!lines.length||lines.some(r=>r.length!==columns.length||r.some(c=>c.length>3000)))return null;
 return {columns,rows:lines};
}
export function sourceTableMarkdown(table:SourceTable):string {
 const cell=(s:string)=>s.replace(/\\/g,'\\\\').replace(/\|/g,'\\|').replace(/[\r\n]+/g,' ').replace(/</g,'&lt;').replace(/>/g,'&gt;');
 return [table.columns.map(cell).join(' | '),table.columns.map(()=>'---').join(' | '),...table.rows.map(r=>r.map(cell).join(' | '))].join('\n');
}
export function subjectDefinition(text:string,aliases:string[],contains:(text:string,names:string[])=>boolean):string|undefined {
 for(const paragraph of text.split(/\n\s*\n/u).map(s=>s.replace(/\s+/g,' ').trim())){
  if(paragraph.length<30||paragraph.length>2000)continue;
  const sentences=paragraph.split(/(?<=[.!?])\s+(?=[А-ЯA-Z])/u),first=sentences[0];
  const verb=/(?:\bis\b|является|представляет собой|[—–])/iu.exec(first);
  if(verb&&verb.index<=200&&contains(first.slice(0,verb.index),aliases)&&/\b(?:character|playable|aeon|product|library|framework|language)\b|(?:персонаж(?:ем|а)?|героин(?:я|ей)|эон(?:ом)?|продукт(?:ом)?|библиотек(?:а|ой)|язык(?:ом)?)(?=$|[\s,.!;])/iu.test(first.slice(verb.index,verb.index+220)))return sentences.slice(0,2).join(' ');
 }
 return undefined;
}
