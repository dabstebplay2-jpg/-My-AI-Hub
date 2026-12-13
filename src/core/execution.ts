import type {RequestContextDiagnostic as importDiagnostic} from './providers/openai-compatible';
import {restoreAnswerProgress,type AnswerProgress} from './answer-progress';
import {restoreIntent} from './intent';
export type ExecutionStatus='preparing'|'generating'|'calling_tool'|'awaiting_approval'|'running'|'retrying'|'error'|'stopped'|'limited'|'completed'|'partial';
export type ExecutionType='model'|'tool'|'search'|'command'|'system';
export interface ExecutionEvent {
  id:string;runId:string;type:ExecutionType;status:ExecutionStatus;timestamp:number;
  payload:{summary:string;tool?:string;arguments?:unknown;result?:string;error?:string;attempt?:number;elapsedMs?:number};
}
export interface CommittedOperation {key:string;tool:'create_file'|'run_command';result:{ok:true;text:string};timestamp:number}
export interface ExecutionTask {id:string;request:string;provider:string;model:string;capabilities:string[];parentRunId?:string;intent?:import('./intent').TaskIntent}
export interface ExecutionContext extends importDiagnostic {inputTokens?:number;outputTokens?:number;historyMessages:number;compacted:boolean;documents:string[]}
export interface ContextCompaction {at:number;before:number;after:number;method?:string}
export interface ExecutionRun {version:1;id:string;status:ExecutionStatus;startedAt:number;finishedAt?:number;events:ExecutionEvent[];task?:ExecutionTask;progress?:AnswerProgress;committed?:CommittedOperation[];context?:ExecutionContext;contextCompactions?:ContextCompaction[];contextCompactionCount?:number;workingContext?:{version:1;summary:string};recovery?:'interrupted'|'operation-unverified'}
export const terminalStatus=(status:ExecutionStatus)=>['completed','partial','error','stopped','limited'].includes(status);
export const canContinueExecution = (run: ExecutionRun) => terminalStatus(run.status) && run.status !== 'completed' && run.recovery !== 'operation-unverified';
export const unverifiedOperationMessage = 'Последняя команда или запись файла была прервана. Проверьте её результат перед новым запросом.';
export const executionLabels:Record<ExecutionStatus,string>={preparing:'Подготовка',generating:'Генерация ответа',calling_tool:'Вызов инструмента',awaiting_approval:'Требуется подтверждение',running:'Выполняется',retrying:'Повторная попытка',error:'Ошибка',stopped:'Остановлено пользователем',limited:'Достигнут лимит',completed:'Завершено',partial:'Частичный результат'};
export const toolLabels:Record<string,string>={list_files:'Просмотр папки',read_file:'Чтение файла',create_file:'Создание файла',run_command:'Выполнение команды',run_python:'Запуск Python',read_python_artifact:'Чтение артефакта Python',web_search:'Поиск источников',read_webpage:'Чтение страницы',local_search:'Поиск по файлам',calculate:'Вычисление',image_search:'Поиск изображений',video_search:'Поиск видео','dabsteb-ui':'Интерактивный ответ',read_attachment:'Чтение вложения',list_attachments:'Просмотр вложений',discover_tools:'Выбор возможностей'};

export function newExecution():ExecutionRun {return {version:1,id:crypto.randomUUID(),status:'preparing',startedAt:Date.now(),events:[]};}
// Upserts happen at the source; streaming status changes keep the same event identity.
export function upsertExecution(run:ExecutionRun,event:ExecutionEvent):ExecutionRun {
  if(event.runId!==run.id)return run;
  const existing=run.events.findIndex(item=>item.id===event.id);
  const events=existing<0?[...run.events,event]:run.events.map((item,i)=>i===existing?event:item);
  return {...run,status:terminalStatus(run.status)||terminalStatus(event.status)?run.status:event.status,events:events.slice(-600)};
}
export function redactDiagnostic(value:unknown,secrets:string[]=[],depth=0,maxStringLength=24000):unknown {
  if(depth>10)return '[Слишком глубокая структура]';
  if(typeof value==='string'){
    let clean=value;
    for(const secret of secrets.filter(item=>item.length>0))clean=clean.replaceAll(secret,'[СКРЫТО]');
    clean=clean.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9+/_=.-]+/gi,'$1 [СКРЫТО]')
      .replace(/((?:api[_-]?key|password|passwd|secret|access[_-]?token|refresh[_-]?token|token|authorization)(?:\\?["'])?\s*[=:]\s*(?:\\?["'])?)[^\s"'\\&,;}]+/gi,'$1[СКРЫТО]')
      .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi,'$1[СКРЫТО]@');
    return clean.slice(0,maxStringLength);
  }
  if(Array.isArray(value))return value.slice(0,100).map(item=>redactDiagnostic(item,secrets,depth+1,maxStringLength));
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).slice(0,100).map(([key,item])=>[key,/authorization|api.?key|password|secret|credential|(?:^|[_-])token$/i.test(key)?'[СКРЫТО]':redactDiagnostic(item,secrets,depth+1,maxStringLength)]));
  return value;
}
export function redactExecutionEvent(event:ExecutionEvent,secrets:string[]=[]):ExecutionEvent {
  const clean=redactDiagnostic(event,secrets) as ExecutionEvent;
  // Reader results are independently bounded (1 MiB for local text). Keep the
  // complete receipt in history; only its model-facing excerpt is shortened.
  for(const key of ['result','error'] as const)if(typeof event.payload[key]==='string')clean.payload[key]=String(redactDiagnostic(event.payload[key],secrets,0,1_048_576));
  return clean;
}
const statuses=new Set(Object.keys(executionLabels));
export function restoreExecution(value:unknown):ExecutionRun|null {
  if(!value||typeof value!=='object')return null;
  const raw=value as Partial<ExecutionRun>;
  if(raw.version!==1||typeof raw.id!=='string'||!statuses.has(raw.status||'')||!Array.isArray(raw.events)||!Number.isFinite(raw.startedAt))return null;
  const interrupted = !terminalStatus(raw.status!);
  const unique=new Map<string,ExecutionEvent>();
  for(const event of raw.events.slice(-600)){
    if(!event||typeof event!=='object'||typeof event.id!=='string'||event.runId!==raw.id||!statuses.has(event.status)||!['model','tool','search','command','system'].includes(event.type)||!Number.isFinite(event.timestamp)||!event.payload||typeof event.payload.summary!=='string')continue;
    const clean=redactExecutionEvent(event);
    unique.set(clean.id,clean);
  }
  const events = [...unique.values()];
  const unverified = interrupted && events.some(event => {
    if (!['running', 'calling_tool', 'retrying'].includes(event.status) || event.payload.result) return false;
    return event.payload.tool === 'run_command' || event.payload.tool === 'create_file' ||
      event.type === 'command' && /^(?:Выполняется \(|Записываю и проверяю файл)/u.test(event.payload.summary);
  });
  const recovery = raw.recovery === 'operation-unverified' || unverified ? 'operation-unverified' :
    raw.recovery === 'interrupted' || interrupted ? 'interrupted' : undefined;
  const task=raw.task&&typeof raw.task==='object'&&typeof raw.task.id==='string'&&typeof raw.task.request==='string'&&typeof raw.task.model==='string'&&typeof raw.task.provider==='string'&&Array.isArray(raw.task.capabilities)?{...raw.task,request:raw.task.request.slice(0,24000),capabilities:raw.task.capabilities.filter(value=>typeof value==='string').slice(0,50)}:undefined;
  const committed=Array.isArray(raw.committed)?raw.committed.filter(operation=>operation&&/^[a-f0-9]{64}$/.test(operation.key)&&['create_file','run_command'].includes(operation.tool)&&operation.result?.ok===true&&typeof operation.result.text==='string'&&Number.isFinite(operation.timestamp)).slice(-96).map(operation=>({...operation,result:{ok:true as const,text:operation.result.text.slice(0,24000)}})):[];
  const context=raw.context&&Number.isFinite(raw.context.estimatedInputTokens)&&Number.isFinite(raw.context.outputLimit)&&Array.isArray(raw.context.documents)?{...raw.context,documents:raw.context.documents.filter(value=>typeof value==='string').slice(0,100)}:undefined;
  const contextCompactions=Array.isArray(raw.contextCompactions)?raw.contextCompactions.filter(item=>item&&Number.isFinite(item.at)&&Number.isFinite(item.before)&&Number.isFinite(item.after)&&item.before>=0&&item.after>=0).slice(-24).map(item=>({...item,method:typeof item.method==='string'?item.method.slice(0,80):undefined})):[];
  const contextCompactionCount=Number.isSafeInteger(raw.contextCompactionCount)&&raw.contextCompactionCount!>=contextCompactions.length?raw.contextCompactionCount:contextCompactions.length;
  const workingContext=raw.workingContext?.version===1&&typeof raw.workingContext.summary==='string'?{version:1 as const,summary:String(redactDiagnostic(raw.workingContext.summary)).slice(0,16000)}:undefined;
  return {version:1,id:raw.id,status:interrupted?'stopped':raw.status!,startedAt:raw.startedAt!,finishedAt:raw.finishedAt||Date.now(),
    events:events.map(event=>terminalStatus(event.status)?event:{...event,status:'stopped',payload:{...event.payload,summary:event.payload.summary+' · прервано перезапуском'}}),
    task:task?{...task,intent:restoreIntent(task.intent)}:undefined,progress:restoreAnswerProgress(raw.progress),committed,context,contextCompactions,contextCompactionCount,workingContext,
    ...(recovery?{recovery}:{})};
}
export function executionSummary(run:ExecutionRun):string {
  const actions=run.events.filter(event=>['tool','search','command'].includes(event.type));
  if(terminalStatus(run.status))return `${executionLabels[run.status]}${actions.length?' · '+actions.length+' действий':''}`;
  if(run.status==='awaiting_approval')return executionLabels[run.status];
  const current=[...run.events].reverse().find(event=>!terminalStatus(event.status));
  return `Работаю · ${current?.payload.summary||executionLabels[run.status]}`;
}

export function legacyExecution(steps:{kind:string;text:string}[],chatId:string,index:number,updatedAt:number):ExecutionRun|null {
  const id=`${chatId}:legacy:${index}`;const events:ExecutionEvent[]=[];let current:ExecutionEvent|undefined;
  for(const step of steps.slice(-600)){
    if(step.kind==='thought'||/^Tool Calling · (?:запрос|структурированных)/.test(step.text))continue;
    if(step.kind==='action'){
      current={id:`${id}:${events.length}`,runId:id,type:'tool',status:'partial',timestamp:updatedAt,payload:{summary:step.text.split('\n')[0].slice(0,120)}};
      const name=step.text.match(/^Вызов инструмента:\s*(\w+)/)?.[1];if(name){current.payload.summary=toolLabels[name]||'Действие';current.payload.tool=name;}
      events.push(current);
    }else if(current){current.payload.result=String(redactDiagnostic(step.text));if(/(?:ошибка|отклонена|не выполнялась)/i.test(step.text))current.status='error';}
    else events.push({id:`${id}:${events.length}`,runId:id,type:'system',status:'partial',timestamp:updatedAt,payload:{summary:'Сохранённое действие',result:String(redactDiagnostic(step.text))}});
  }
  if(!events.length)return null;
  return {version:1,id,status:'partial',startedAt:updatedAt,finishedAt:updatedAt,events:events.map(event=>redactDiagnostic(event) as ExecutionEvent)};
}
