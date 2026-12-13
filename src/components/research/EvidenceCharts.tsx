import type {ResearchReport} from '../../core/research/types';
import {openWebUrl} from '../../core/native';
export function chartTables(report:ResearchReport){
  const charts:{title:string;url:string;unit:string;points:{label:string;value:number}[]}[]=[];
  for(const doc of report.documents){for(const table of doc.tables){
    const rows=table.split('\n').map(row=>row.split('|').map(cell=>cell.trim()));if(rows.length<4)continue;
    for(let column=1;column<Math.min(rows[0].length,4);column++){
      const cells=rows.slice(1,13);const matches=cells.map(row=>row[column]?.match(/^(-?\d+(?:[.,]\d+)?)\s*(%|GB|MB|млн|тыс)?$/));
      if(matches.length<3||matches.some(match=>!match)||new Set(matches.map(match=>match?.[2]||'')).size!==1)continue;
      if(matches.some(match=>/^-?\d{1,3}[.,]\d{3}$/.test(match![1])))continue; // Ambiguous decimal vs thousands separator.
      charts.push({title:rows[0][column]||'Числовые данные источника',url:doc.url,unit:matches[0]?.[2]||'',points:cells.map((row,index)=>({label:row[0].slice(0,70),value:Number(matches[index]![1].replace(',','.'))}))});break;
    }
  }}return charts.slice(0,3);
}
export function EvidenceCharts({report}:{report:ResearchReport}){
  const charts=chartTables(report);if(!charts.length)return null;
  return <div className="research-charts">{charts.map((chart,index)=>{const max=Math.max(...chart.points.map(point=>Math.abs(point.value)),1);return <figure key={index}><figcaption>{chart.title}{chart.unit?' · '+chart.unit:''}</figcaption><div>{chart.points.map(point=><div className="research-chart-row" key={point.label}><span>{point.label}</span><i style={{width:Math.max(1,Math.abs(point.value)/max*100)+'%'}} title={`${point.label}: ${point.value} ${chart.unit}`}/><b>{point.value}</b></div>)}</div><button onClick={()=>void openWebUrl(chart.url)}>Числа из таблицы источника ↗</button></figure>;})}</div>;
}
