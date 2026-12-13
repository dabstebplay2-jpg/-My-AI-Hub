import {useRef} from 'react';
import type {CSSProperties} from 'react';
import type {ExecutionRun} from '../core/execution';

const parts:Record<string,string>={
  calibrationAdjustment:'Поправка по токенизатору',system:'Системные инструкции',history:'История диалога',
  memory:'Память',project:'Контекст проекта',attachments:'Вложения',artifacts:'Артефакты',
  toolSchemas:'Схемы инструментов',toolResults:'Результаты инструментов',toolCalls:'Аргументы инструментов',
  overhead:'Служебные данные',
};
const number=(value:number|undefined)=>Number.isFinite(value)?value!.toLocaleString('ru-RU'):'—';

export function ContextMonitor({run,provider,model}:{run?:ExecutionRun;provider:string;model:string}){
  const popup=useRef<HTMLDetailsElement>(null);
  const context=run?.context;
  const used=context?.inputTokens??context?.estimatedInputTokens;
  const windowSize=context?.availableWindow;
  const ratio=windowSize&&used!==undefined?Math.min(1,used/windowSize):0;
  const remaining=context?.inputBudget!==undefined&&used!==undefined?context.inputBudget-used:undefined;
  const breakdown=Object.entries(context?.breakdown||{}).filter(([,value])=>Number.isFinite(value)&&value!==0).sort((a,b)=>b[1]-a[1]);
  const source=context?.inputTokens!==undefined?'по данным провайдера':context?.countSource==='provider-tokenizer'?'по токенизатору модели':'локальная оценка';
  const size=windowSize?`${Math.round(ratio*100)}%`:'—';
  return <details className="composer-context" ref={popup} onKeyDown={event=>{
    if(event.key==='Escape'&&popup.current?.open){event.stopPropagation();popup.current.open=false;popup.current.querySelector('summary')?.focus();}
  }}>
    <summary className="composer-context-trigger" aria-label="Контекст модели" title={windowSize?`Контекст модели · ${size}`:'Контекст модели'}>
      <span className="composer-context-ring" data-warning={remaining!==undefined&&remaining<=128} style={{'--context-fill':size==='—'?'0%':size} as CSSProperties} aria-hidden="true"/>
    </summary>
    <div className="composer-context-detail">
      <strong>Контекст модели</strong>
      <p>{provider} · {model}</p>
      {context?<><dl>
        <dt>Входные токены ({source})</dt><dd>{number(used)}</dd>
        <dt>Объявленный максимум</dt><dd>{number(context.modelMaximum)}</dd>
        <dt>Окно запроса</dt><dd>{number(windowSize)}</dd>
        <dt>Остаток бюджета входа</dt><dd>{number(remaining===undefined?undefined:Math.max(0,remaining))}</dd>
        <dt>Резерв ответа</dt><dd>{number(context.outputLimit)}</dd>
        <dt>Резерв формата</dt><dd>{number(context.safetyReserve)}</dd>
        <dt>Размер запроса</dt><dd>{number(context.requestBytes)} байт</dd>
        {context.outputTokens!==undefined&&<><dt>Выходные токены провайдера</dt><dd>{number(context.outputTokens)}</dd></>}
      </dl>
        {(remaining!==undefined&&remaining<=128||context.stopReason)&&<p role="status">{context.stopReason||'Входной бюджет почти исчерпан.'}</p>}
        {breakdown.length>0&&<details><summary>Состав запроса · локальные оценки</summary><dl>{breakdown.map(([key,value])=>
          <div className="composer-context-row" key={key}><dt>{parts[key]||key}</dt><dd>{number(value)}</dd></div>)}</dl></details>}
        <details><summary>Упаковка контекста · {run?.contextCompactionCount||0}</summary>
          {run?.contextCompactions?.map((row,index)=><p key={index}>{new Date(row.at).toLocaleTimeString('ru-RU')} · {number(row.before)} → {number(row.after)} токенов{row.method==='provider-tokenizer'?' по токенизатору':' (оценка)'}</p>)}
          {context.reductions?.map((item,index)=><p key={index}>{item}</p>)}
        </details>
      </>:<p>Данные появятся после первого запроса к этой модели.</p>}
    </div>
  </details>;
}
