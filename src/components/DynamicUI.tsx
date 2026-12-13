import {useId,useState} from 'react';
import {applyUIAction,evaluateUI,formatUI,resolveAtom,type UIDocument,type UINode,type UIValues} from '../core/dynamic-ui';
import type {ResponseAsset as Asset} from '../core/response-assets';
import {ResponseAsset} from './ResponseAsset';

interface Props {document:UIDocument;values?:UIValues;onChange:(values:UIValues)=>void;assets?:Asset[]}
export function DynamicUI({document,values={},onChange,assets=[]}:Props){
  const prefix=useId();
  const [tabs,setTabs]=useState<Record<string,number>>({});
  const [actionError,setActionError]=useState('');
  let state:UIValues;
  try{state=evaluateUI(document,values);}catch{return <div role="alert" className="inline-error">Не удалось вычислить значения. <button onClick={()=>onChange({...document.state})}>Сбросить изменения</button></div>;}
  const set=(key:string,value:string|number|boolean)=>onChange({...values,[key]:value});
  const interpolate=(text:string)=>text.replace(/\{\{([A-Za-z]\w*)\}\}/g,(_,key:string)=>formatUI(state[key]??''));
  const render=(nodes:UINode[],path='root'):React.ReactNode=>nodes.map((node,index)=>{
    const key=path+':'+index;const id=prefix+':'+key;
    const condition=node.visibleWhen;
    if(condition){const current=state[condition.ref];if(!(condition.op==='eq'?current===condition.value:typeof current==='number'&&typeof condition.value==='number'&&(condition.op==='gt'?current>condition.value:current<condition.value)))return null;}
    const value=resolveAtom(node.value,state);
    const text=node.text?interpolate(node.text):'';
    const label=node.label||'';
    const inputValue=node.bind?state[node.bind]:'';
    const numeric=(raw:string)=>{const n=Number(raw);if(Number.isFinite(n))set(node.bind!,Math.max(node.min??-1e15,Math.min(node.max??1e15,n)));};
    switch(node.type){
      case 'image':case 'file':return <ResponseAsset key={key} asset={assets.find(asset=>asset.id===node.asset&&asset.kind===node.type)} label={label} caption={node.caption}/>;
      case 'input':return <label className="ui-field" key={key} htmlFor={id}><span>{label}</span><input id={id} type={node.inputType==='text'?'text':'number'} min={node.min} max={node.max} step={node.step??'any'} maxLength={2000} value={String(inputValue)} onChange={event=>node.inputType==='text'?set(node.bind!,event.target.value):numeric(event.target.value)}/></label>;
      case 'toggle':return <label className="ui-toggle" key={key}><input type="checkbox" checked={inputValue===true} onChange={event=>set(node.bind!,event.target.checked)}/><span>{label}</span></label>;
      case 'slider':return <label className="ui-field" key={key} htmlFor={id}><span>{label}<output>{formatUI(inputValue,node.format)}</output></span><input id={id} type="range" min={node.min??0} max={node.max??100} step={node.step??1} value={Number(inputValue)} onChange={event=>numeric(event.target.value)}/></label>;
      case 'button':return <button className="secondary-btn" key={key} onClick={()=>{try{if(node.action)onChange(applyUIAction(document,values,node.action));setActionError('');}catch(error){setActionError(error instanceof Error?error.message:'Не удалось выполнить действие');}}}>{label||'Применить'}</button>;
      case 'calculation':return <div key={key} className={`ui-calculation ${typeof value==='number'&&value<0?'negative':''}`}><span>{label}</span><output aria-live="polite" aria-label={label}>{formatUI(value,node.format)}</output>{text&&<small>{text}</small>}</div>;
      case 'progress':return <div key={key} className="ui-progress"><span>{label} <output>{formatUI(value,node.format)}</output></span><progress aria-label={label} value={Math.max(0,Number(value)||0)} max={Math.max(1,node.max??100)}/></div>;
      case 'table':return <div key={key} className="ui-table"><table><caption>{label}</caption><thead><tr>{node.columns?.map((column,i)=><th key={i} scope="col">{column}</th>)}</tr></thead><tbody>{node.rows?.map((row,i)=><tr key={i}>{row.map((cell,j)=><td key={j}>{formatUI(resolveAtom(cell,state))}</td>)}</tr>)}</tbody></table></div>;
      case 'chart':{
        const series=node.series||[];const maximum=Math.max(1,...series.map(entry=>Math.abs(Number(resolveAtom(entry.value,state)))||0));
        return <figure className="ui-chart" key={key} aria-label={label||'Диаграмма'}><figcaption>{label}</figcaption>{series.map((entry,i)=>{const n=Number(resolveAtom(entry.value,state))||0;return <div key={i} className={`ui-chart-row ${n<0?'negative':''}`}><span>{entry.label}</span><div className="ui-chart-track"><i style={{width:Math.min(100,Math.abs(n)/maximum*100)+'%',background:`var(--chart-${i%5+1})`}}/></div><output>{formatUI(n,node.format)}</output></div>;})}</figure>;
      }
      case 'tabs':{const active=tabs[key]??0;return <section key={key} className="ui-tabs"><div role="tablist" aria-label={label||'Разделы'}>{node.tabs?.map((tab,i)=><button role="tab" id={id+'-tab-'+i} aria-selected={active===i} aria-controls={id+'-panel-'+i} tabIndex={active===i?0:-1} key={i} onClick={()=>setTabs(old=>({...old,[key]:i}))} onKeyDown={event=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){event.preventDefault();const length=node.tabs!.length;const next=event.key==='Home'?0:event.key==='End'?length-1:(active+(event.key==='ArrowLeft'?-1:1)+length)%length;setTabs(old=>({...old,[key]:next}));window.setTimeout(()=>globalThis.document.getElementById(id+'-tab-'+next)?.focus(),0);}}}>{tab.label}</button>)}</div><div role="tabpanel" id={id+'-panel-'+active} aria-labelledby={id+'-tab-'+active}>{render(node.tabs?.[active]?.children||[],key+':'+active)}</div></section>;}
      case 'details':return <details className="ui-details" key={key}><summary>{label||'Подробнее'}</summary>{render(node.children||[],key)}</details>;
      case 'card':return <section className="ui-card" key={key}>{label&&<strong>{label}</strong>}{text&&<p>{text}</p>}{node.value!==undefined&&<output>{formatUI(value,node.format)}</output>}{render(node.children||[],key)}</section>;
      default:return <div className="ui-text" key={key}>{label&&<strong>{label}</strong>}{text&&<p>{text}</p>}{node.value!==undefined&&<output>{formatUI(value,node.format)}</output>}</div>;
    }
  });
  return <section className="dynamic-ui" aria-label={document.title}><header><span className="dynamic-badge">Интерактивный ответ</span><h3>{document.title}</h3></header>{actionError&&<p role="alert" className="inline-error">{actionError}</p>}<div className="dynamic-content">{render(document.components)}</div><footer>Изменения сохраняются в этом чате</footer></section>;
}
