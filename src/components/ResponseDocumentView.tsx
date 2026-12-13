import {memo,useState,type ReactNode} from 'react';
import type {ResponseBlock} from '../core/response-document';
import type {ResponseAsset as Asset} from '../core/response-assets';
import {ResponseAsset} from './ResponseAsset';

function DataTable({block}:{block:Extract<ResponseBlock,{type:'table'}>}){
 const [status,setStatus]=useState('');
 return <figure className="response-data"><div className="response-table-scroll" tabIndex={0} role="region" aria-label={block.caption||'Таблица'}><table><thead><tr>{block.columns.map((c,i)=><th key={i} scope="col">{c}</th>)}</tr></thead><tbody>{block.rows.map((r,i)=><tr key={i}>{r.map((v,j)=><td key={j}>{typeof v==='string'&&v.length>300?<details><summary>Условия и полное описание</summary>{v}</details>:v}</td>)}</tr>)}</tbody></table></div>{block.caption&&<figcaption>{block.caption}</figcaption>}<button className="text-btn" onClick={()=>{void navigator.clipboard.writeText([block.columns,...block.rows].map(r=>r.map(v=>String(v).replace(/[\t\r\n]/g,' ')).join('\t')).join('\n')).then(()=>setStatus('Скопировано')).catch(()=>setStatus('Не удалось скопировать'));}}>Копировать таблицу</button><span role="status">{status}</span></figure>;
}
function Chart({block}:{block:Extract<ResponseBlock,{type:'chart'}>}){
 const values=block.points.map(p=>p.value);const low=Math.min(0,...values),high=Math.max(0,...values),range=high-low||1;
 const x=(i:number)=>40+i*520/Math.max(1,values.length-1),y=(v:number)=>200-(v-low)/range*170;
 const sum=values.reduce((n,v)=>n+v,0);let angle=0;
 return <figure className="response-data response-chart"><figcaption>{block.title}{block.unit?' · '+block.unit:''}</figcaption><svg viewBox="0 0 600 230" role="img" aria-label={block.title}>
 {block.kind==='pie'?block.points.map((p,i)=>{const start=angle;angle+=sum?p.value/sum*Math.PI*2:0;const end=angle;const d=`M300 115 L${300+90*Math.sin(start)} ${115-90*Math.cos(start)} A90 90 0 ${end-start>Math.PI?1:0} 1 ${300+90*Math.sin(end)} ${115-90*Math.cos(end)} Z`;return p.value===sum&&sum>0?<circle key={i} cx="300" cy="115" r="90" fill="var(--accent)"/>:<path key={i} d={d} fill="var(--accent)" opacity={.35+.65*(i+1)/values.length}><title>{p.label}: {p.value} {block.unit}</title></path>;}):<><line x1="30" y1={y(0)} x2="580" y2={y(0)} stroke="currentColor"/>{block.kind==='line'?<><polyline points={values.map((v,i)=>`${x(i)},${y(v)}`).join(' ')} fill="none" stroke="var(--accent)" strokeWidth="3"/>{values.map((v,i)=><circle key={i} cx={x(i)} cy={y(v)} r="4" fill="var(--accent)"><title>{block.points[i].label}: {v}</title></circle>)}</>:values.map((v,i)=><rect key={i} x={35+i*540/values.length} y={Math.min(y(v),y(0))} width={Math.max(1,450/values.length)} height={Math.abs(y(v)-y(0))||1} fill="var(--accent)"><title>{block.points[i].label}: {v}</title></rect>)}</>}
 </svg><ul className="response-chart-legend">{block.points.map((p,i)=><li key={i}>{p.label}: <strong>{p.value} {block.unit}</strong></li>)}</ul><details><summary>Данные графика · {block.points.length}</summary><table><thead><tr><th>Показатель</th><th>{block.unit||'Значение'}</th></tr></thead><tbody>{block.points.map((p,i)=><tr key={i}><td>{p.label}</td><td>{p.value}</td></tr>)}</tbody></table></details>{block.sourceIds.length>0&&<small>Источники: {block.sourceIds.join(' · ')}</small>}</figure>;
}
export function ResponseDocumentBlock({block,assets,markdown,interactive}:{block:ResponseBlock;assets:Asset[];contextKey?:string;markdown:(text:string,key:string)=>ReactNode;interactive:(block:Extract<ResponseBlock,{type:'interactive'}>)=>ReactNode}){
 switch(block.type){
  case 'markdown':return markdown(block.text,block.id);
  case 'interactive':return interactive(block);
  case 'media':return <figure className={'response-media-layout '+block.layout}>{block.assetIds.map((id,i)=><ResponseAsset key={id+':'+i} asset={assets.find(a=>a.id===id)}/>)}{block.caption&&<figcaption>{block.caption}</figcaption>}</figure>;
  case 'table':return <DataTable block={block}/>;
  case 'chart':return <Chart block={block}/>;
  case 'timeline':return <ol className="response-timeline">{block.items.map((item,i)=><li key={i}><strong>{item.date}</strong><p>{item.text}</p></li>)}</ol>;
  case 'details':return <details className="answer-disclosure"><summary>{block.title}</summary>{markdown(block.text,block.id)}</details>;
 }
}
// A token appended to a later block must not rebuild already committed sections.
// Context is compared explicitly so a new source/asset can still update a block.
export const StableResponseBlock=memo(ResponseDocumentBlock,(a,b)=>JSON.stringify(a.block)===JSON.stringify(b.block)&&a.contextKey===b.contextKey&&a.assets.length===b.assets.length&&a.assets.every((v,i)=>Object.keys(v).every(k=>v[k as keyof Asset]===b.assets[i][k as keyof Asset])&&Object.keys(v).length===Object.keys(b.assets[i]).length));
