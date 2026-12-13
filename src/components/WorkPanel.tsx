import {useEffect,useState,type ReactNode} from 'react';
import {Check,ChevronDown,ChevronRight,Loader2,Minus,Square,X,AlertCircle} from 'lucide-react';
import {canContinueExecution,executionLabels,executionSummary,terminalStatus,redactDiagnostic,unverifiedOperationMessage,type ExecutionRun} from '../core/execution';
import {usePanelResize} from './usePanelResize';

interface TimelineProps {run:ExecutionRun;liveOutput?:string;secrets?:string[]}
function DiagnosticResult({text,secrets}:{text:string;secrets:string[]}){
  const [limit,setLimit]=useState(24000);
  const clean=String(redactDiagnostic(text,secrets,0,1_048_576));
  return <><pre>{clean.slice(0,limit)}</pre>{clean.length>limit&&<button className="text-btn" onClick={()=>setLimit(n=>n+24000)}>Показать следующие 24 000 символов ({clean.length-limit} осталось)</button>}</>;
}
function ExecutionTimeline({run,liveOutput,secrets=[]}:TimelineProps){
  const [limit,setLimit]=useState(40);
  return <div className="work-timeline">
    {run.recovery==='operation-unverified'&&<p role="status">{unverifiedOperationMessage}</p>}
    {run.recovery==='interrupted'&&<p>Задача остановлена при закрытии приложения. Сохранённые действия доступны ниже.</p>}
    {run.task&&<details className="work-step"><summary>Инструменты модели</summary><div className="work-step-detail"><p>Провайдер: {run.task.provider}. Модель: {run.task.model}.</p><p>Последний подготовленный запрос: {run.task.capabilities.join(', ')||'без инструментов'}. Перечень может быть сокращён по возможностям модели и бюджету контекста.</p><p>Регистрация и причины фильтрации — в действии «Доступность инструментов».</p></div></details>}
    {run.context&&<details className="work-step context-details"><summary>Контекст запроса</summary><div className="work-step-detail"><p>{run.context.inputTokens!==undefined?`Вход: ${run.context.inputTokens.toLocaleString('ru-RU')} токенов (по данным провайдера)`:`Вход: примерно ${run.context.estimatedInputTokens.toLocaleString('ru-RU')} токенов (оценка по тексту)`}</p>{run.context.outputTokens!==undefined&&<p>Выход: {run.context.outputTokens.toLocaleString('ru-RU')} токенов (по данным провайдера)</p>}<p>{run.context.requestedWindow?`Запрошенное окно Ollama: ${run.context.requestedWindow.toLocaleString('ru-RU')}. `:''}{run.context.modelMaximum?`Максимум модели: ${run.context.modelMaximum.toLocaleString('ru-RU')}. `:'Максимум модели не сообщён. '}{run.context.allocatedWindow?`Выделено сервером: ${run.context.allocatedWindow.toLocaleString('ru-RU')}. `:run.context.contextSource==='fallback'?'Окно оценено консервативно; метаданные недоступны. ':''}Лимит ответа: {run.context.outputLimit.toLocaleString('ru-RU')}.</p>{run.context.inputBudget!==undefined&&<p>Бюджет входа: {run.context.inputBudget.toLocaleString('ru-RU')} токенов. До упаковки: примерно {run.context.beforeCompactionTokens?.toLocaleString('ru-RU')}. Размер запроса: {run.context.requestBytes?.toLocaleString('ru-RU')} байт. Оценка не заменяет подсчёт провайдера.</p>}<p>Модель: {run.context.model||run.task?.model}. Провайдер: {run.context.provider||run.task?.provider}. Доступное окно: {run.context.availableWindow?.toLocaleString('ru-RU')||'не сообщено'}. Метод подсчёта: {run.context.countSource||'оценка'}.</p>{run.context.breakdown&&<table><thead><tr><th>Часть запроса</th><th>Оценка токенов</th></tr></thead><tbody>{Object.entries(run.context.breakdown).map(([key,value])=><tr key={key}><td>{{calibrationAdjustment:'Поправка по измеренному неизменному префиксу',system:'Системные инструкции',history:'Диалог',memory:'Память',project:'Проект',attachments:'Вложения',artifacts:'Артефакты',toolSchemas:'Схемы инструментов',toolResults:'Результаты инструментов',toolCalls:'Аргументы вызовов',overhead:'Формат и служебные поля'}[key]||key}</td><td>{value.toLocaleString('ru-RU')}</td></tr>)}</tbody></table>}<p>Резерв ответа (включает мышление): {run.context.outputLimit}. Максимум ответа по метаданным: {run.context.maxModelOutput??'не сообщён'}. Явный бюджет мышления: {run.context.reasoningReserve||0}. Запас: {run.context.safetyReserve||0}. Возможности tools: {run.context.toolSupport||'неизвестно'}, изображения: {run.context.imageSupport||'неизвестно'}.</p>{run.context.reductions?.map((text,index)=><p key={index}>{String(redactDiagnostic(text,secrets))}</p>)}{run.context.stopReason&&<p>Остановка: {String(redactDiagnostic(run.context.stopReason,secrets))}</p>}<p>Сообщений истории: {run.context.historyMessages}. {run.context.compacted?'Старые сообщения сжаты для запроса; исходная история сохранена.':'Сжатие истории не применялось.'}</p>{run.context.documents.length>0&&<p>Доступные вложения: {run.context.documents.join(', ')}. В запрос передаются выдержки; полное извлечённое содержимое доступно по фрагментам.</p>}</div></details>}
    {run.context?.reasoningSelection&&<details className="work-step"><summary>Параметры мышления в API-запросе</summary><div className="work-step-detail"><p>Выбор: {run.context.reasoningSelection.choice} · адаптер: {run.context.reasoningSelection.adapter||'по умолчанию API'}</p><pre>{JSON.stringify(redactDiagnostic(run.context.reasoningSelection.parameters,secrets),null,2)}</pre><p>Это параметры фактического отправляемого запроса. Они не подтверждают глубину внутренних рассуждений модели.</p></div></details>}
    {run.events.length>limit&&<button className="text-btn" onClick={()=>setLimit(value=>value+40)}>Предыдущие действия ({run.events.length-limit})</button>}
    {run.events.slice(-limit).map(event=><details open={event.status==='error'} className={`work-step ${event.status}`} key={event.id}>
      <summary><span className="work-step-symbol">{event.status==='completed'?<Check size={15}/>:event.status==='error'?<AlertCircle size={15}/>:terminalStatus(event.status)?<Square size={13}/>:<Loader2 size={15} className="spin"/>}</span><span><strong>{String(redactDiagnostic(event.payload.summary,secrets))}</strong><small>{executionLabels[event.status]}{event.payload.elapsedMs!==undefined?` · ${(event.payload.elapsedMs/1000).toFixed(1)} с`:''}</small></span><ChevronDown size={13}/></summary>
      <div className="work-step-detail">
        <span>{new Date(event.timestamp).toLocaleTimeString('ru-RU')}{event.payload.attempt?` · Попытка ${event.payload.attempt}`:''}</span>
        {event.payload.tool&&<p>Инструмент: <code>{event.payload.tool}</code></p>}
        {event.payload.arguments!==undefined&&<><b>Аргументы</b><pre>{JSON.stringify(redactDiagnostic(event.payload.arguments,secrets),null,2)}</pre></>}
        {event.payload.result&&<><b>Результат</b><DiagnosticResult text={event.payload.result} secrets={secrets}/></>}
        {liveOutput&&event.type!=='model'&&!terminalStatus(event.status)&&<><b>Текущий вывод</b><pre>{String(redactDiagnostic(liveOutput,secrets))}</pre></>}
        {event.payload.error&&<><b>Ошибка</b><pre>{String(redactDiagnostic(event.payload.error,secrets))}</pre></>}
      </div>
    </details>)}
  </div>;
}
export function WorkIndicator({run,onOpen}:{run:ExecutionRun;onOpen:()=>void}){
  return <button className={`work-indicator ${run.status}`} onClick={onOpen}>{executionSummary(run)}<ChevronRight size={14}/></button>;
}
interface InlineProps extends TimelineProps {autoExpand?:boolean;approval?:ReactNode;onStop?:()=>void;onContinue?:()=>void;onInspect?:()=>void}
export function InlineWork({run,autoExpand=true,approval,onStop,onContinue,onInspect,...rest}:InlineProps){
  const [open,setOpen]=useState(false);
  const busy=!terminalStatus(run.status);
  useEffect(()=>{
    if(run.events.some(event=>event.status==='error')){setOpen(true);return;}
    if(!autoExpand||!busy||!run.events.some(event=>event.type!=='model'))return;
    const timer=setTimeout(()=>setOpen(true),Math.max(0,3500-(Date.now()-run.startedAt)));
    return ()=>clearTimeout(timer);
  },[run.id,run.events.length,run.startedAt,autoExpand,busy]);
  return <section className="inline-work" aria-label="Работаю">
    <details open={open} onToggle={event=>setOpen(event.currentTarget.open)}>
      <summary className={`work-indicator ${run.status}`}>{busy?<Loader2 size={14} className="spin"/>:run.status==='completed'?<Check size={14}/>:<AlertCircle size={14}/>}<span role="status">{executionSummary(run)}</span><ChevronDown size={14}/></summary>
      <ExecutionTimeline run={run} {...rest}/>
      <div className="inline-work-actions">{onStop&&<button className="text-btn" onClick={onStop}>Остановить</button>}{onContinue&&canContinueExecution(run)&&<button className="secondary-btn" onClick={onContinue}>Продолжить задачу</button>}{onInspect&&<button className="text-btn" onClick={onInspect}>Отдельный просмотр</button>}</div>
    </details>
    {approval}
  </section>;
}
interface Props {runs:Record<number,ExecutionRun>;selected:number|null;onSelect:(index:number)=>void;onClose:()=>void;onStop?:()=>void;onContinue?:()=>void;approval?:ReactNode;liveOutput?:string;secrets?:string[]}
export function WorkPanel({runs,selected,onSelect,onClose,onStop,onContinue,liveOutput,secrets=[]}:Props){
  const [collapsed,setCollapsed]=useState(false);
  const {width,handle}=usePanelResize('dabsteb-work-width');
  const entries=Object.entries(runs).sort(([a],[b])=>Number(b)-Number(a));
  const run=runs[selected??-1]||entries[0]?.[1];
  return <aside className={`work-panel ${collapsed?'is-collapsed':''}`} style={{width:collapsed?64:width}} aria-label="История выполнения">
    {!collapsed&&<div className="panel-resizer" {...handle}/>}
    <header className="workspace-header"><strong>{collapsed?'DB':'История выполнения'}</strong><div>{!collapsed&&onStop&&<button className="icon-btn" aria-label="Остановить задачу" onClick={onStop}><Square size={14}/></button>}<button className="icon-btn" aria-label={collapsed?'Развернуть панель':'Свернуть панель'} onClick={()=>setCollapsed(!collapsed)}>{collapsed?<ChevronDown size={17}/>:<Minus size={17}/>}</button>{!collapsed&&<button className="icon-btn" aria-label="Закрыть панель Работаю" onClick={onClose}><X size={17}/></button>}</div></header>
    {!collapsed&&<><div className="work-overview">{entries.length>1&&<select aria-label="История выполнения" value={selected!==null&&runs[selected]?selected:entries[0][0]} onChange={event=>onSelect(Number(event.target.value))}>{entries.map(([index,item])=><option key={item.id} value={index}>Ответ {Number(index)+1} · {executionLabels[item.status]}</option>)}</select>}{run?<><span className={`execution-badge ${run.status}`}>{executionLabels[run.status]}</span><p>Действия и подтверждения доступны также в сообщении ассистента.</p></>:<p>Здесь появится история действий.</p>}</div>{run&&<ExecutionTimeline key={run.id} run={run} liveOutput={liveOutput} secrets={secrets}/ >}{onContinue&&run&&canContinueExecution(run)&&<button className="secondary-btn" onClick={onContinue}>Продолжить задачу</button>}</>}
  </aside>;
}
