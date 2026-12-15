import {ContextCapacityError} from './generation-policy';
import {streamChat,OutputLimitError,IncompleteStreamError, type ChatMessage, type StreamChunk, type StreamParams, type ToolCall, type ToolDefinition} from './providers/openai-compatible';
import {toolDiagnostic} from './tool-diagnostics';
import {DEFAULT_OUTPUT_TOKENS,isContextOverflow,toolHistorySummary} from './generation-policy';
import {toolLabels,type ExecutionEvent,type ExecutionStatus} from './execution';
import type {CommittedOperation} from './execution';
import {extractUIBlocks} from './dynamic-ui';
import {errorMessage} from './types';

export interface AgentResult { ok:boolean; text:string; halt?:boolean }
export interface ToolAgentOptions {
  runId?:string;
  execution?:(event:ExecutionEvent)=>void;
  outcome?:(status:ExecutionStatus)=>void;
  tools:()=>ToolDefinition[];
  execute:(name:string,args:Record<string,unknown>)=>Promise<AgentResult>;
  event?:(kind:'action'|'observation',text:string)=>void;
  evidence?:(text:string)=>void;
  nextTurn?:(reason:'retry'|'tool')=>void;
  secrets?:string[];
  maxRounds?:number;
  committed?:CommittedOperation[];
  commit?:(operation:CommittedOperation)=>void;
  verifyCommitted?:(name:string,args:Record<string,unknown>,receipt:AgentResult)=>Promise<AgentResult>;
  maxDurationMs?:number;
  presentationExpected?:boolean;
  checkpoint?:(memory:{version:1;summary:string})=>void;
  draft?:(text:string,revised?:boolean)=>void;
  parallelReads?:boolean;
  research?:{stopReason:()=>string|undefined;context:()=>string;partialAnswer:(reason:string)=>string;needsEvidence?:()=>string[];auditAnswer?:(answer:string)=>string[];groundedAnswer?:()=>string;limited?:()=>boolean;sourceAnswer?:()=>Promise<string|null>;finalAnswer?:(model:Omit<StreamParams,'messages'>)=>Promise<{text:string;status:'completed'|'partial'|'error'}|null>};
}

export class AgentLimitError extends Error {constructor(message:string){super(message);this.name='AgentLimitError';}}
export class AgentRepairError extends Error {constructor(message:string){super(message);this.name='AgentRepairError';}}
export function agentRoundLimit(value:unknown):number {return typeof value==='number'&&Number.isFinite(value)?Math.max(2,Math.min(32,Math.floor(value))):8;}

export async function* streamToolAgent(params:StreamParams, options:ToolAgentOptions):AsyncGenerator<StreamChunk> {
  const userSignal=params.signal;
  const deadline=AbortSignal.timeout(Math.max(1000,Math.min(30*60000,options.maxDurationMs??10*60000)));
  params={...params,signal:userSignal?AbortSignal.any([userSignal,deadline]):deadline};
  const checkStop=()=>{if(deadline.aborted&&!userSignal?.aborted)throw new AgentLimitError('Достигнут лимит времени агентной задачи. Выполненные действия сохранены.');params.signal?.throwIfAborted();};
  const messages:ChatMessage[]=[...params.messages];
  const secrets=[params.apiKey||'',...(options.secrets||[])];
  const retrievalCache=new Map<string,AgentResult>();
  const completedActions=new Map<string,{result:AgentResult;fileContent?:string}>();
  const restoredActions=new Map((options.committed||[]).map(operation=>[operation.key,operation.result]));
  const failures=new Map<string,number>();
  const failureCategories=new Map<string,number>();
  const repeats=new Map<string,number>();
  let failureNumber=0;
  const failureLog:string[]=[];
  let uiAttempted=false,uiSucceeded=false,uiRepairs=0;
  const question=params.contextQuestion||[...params.messages].reverse().find(message=>message.role==='user')?.content;
  const taskQuestion=typeof question==='string'?question:'';
  let researchSeen=!!options.research?.context();let finalReason='';let finalPrompted=false;let contextRetries=0;let evidenceRepairs=0;let groundingRepairs=0;
  const checkpoint=()=>{const summary=toolHistorySummary(messages,taskQuestion);if(summary)options.checkpoint?.({version:1,summary});};
  const partial=()=>{
    return options.research?.partialAnswer(finalReason||'Дальнейшее выполнение ограничено.')||'Исследование завершено частично. Достигнут бюджет выполнения. Результаты и ссылки сохранены в «Работаю»; можно продолжить задачу.';
  };
  const runId=options.runId||crypto.randomUUID();
  const emit=(id:string,type:ExecutionEvent['type'],status:ExecutionStatus,payload:ExecutionEvent['payload'])=>options.execution?.({id:runId+':'+id,runId,type,status,timestamp:Date.now(),payload});
  const maxRounds=agentRoundLimit(options.maxRounds);
  let outputTokens=params.maxOutputTokens??DEFAULT_OUTPUT_TOKENS;
  let continuations=0;
  let emptyRetries=0;
  let count=0;
  try{for(let round=0;round<maxRounds;round++){
    checkStop();
    if(researchSeen&&options.research?.finalAnswer){const answer=await options.research.finalAnswer(params);if(answer){checkStop();options.outcome?.(answer.status);yield {type:'content',text:answer.text};checkpoint();return;}}
    if(researchSeen&&options.research?.sourceAnswer){const answer=await options.research.sourceAnswer();if(answer){checkStop();options.outcome?.('partial');yield {type:'content',text:answer};checkpoint();return;}}
    if(researchSeen&&!finalReason)finalReason=options.research?.stopReason()||(round===maxRounds-1?'Достигнут бюджет шагов исследования.':'');
    if(finalReason&&!finalPrompted){messages.push({role:'user',content:`Заверши исследование: ${finalReason} Дай полноценный ответ по прочитанным сведениям со ссылками, без новых инструментов. Отдели неподтверждённое; отсутствие сведений не означает отсутствия функции.`});finalPrompted=true;}
    let tools=finalReason?[]:options.tools();
    const allowed=new Set(tools.map(tool=>tool.function.name));
    const turnStarted=Date.now();
    emit('model:'+round,'model','generating',{summary:round?'Подготовка следующего шага':'Подготовка ответа',attempt:round+1});
    const deferContent=researchSeen||!!options.draft||options.presentationExpected||tools.some(tool=>tool.function.name==='dabsteb-ui')||params.simpleTask&&tools.some(tool=>['create_file','run_command','run_python'].includes(tool.function.name));
    let content='',reasoning='';const calls:ToolCall[]=[];
    while(true){
      try {
        const researchContext=options.research?.context();
        for await(const chunk of streamChat({...params,messages,tools,contextSections:[...(params.contextSections||[]),...(researchContext?[{id:'agent-research',kind:'results' as const,text:researchContext,priority:1}]:[])],onToolsPrepared:selected=>{allowed.clear();for(const tool of selected)allowed.add(tool.function.name);params.onToolsPrepared?.(selected);},contextQuestion:taskQuestion,maxOutputTokens:outputTokens,onContextPrepared:(packed,summary)=>{messages.splice(0,messages.length,...packed);if(summary)options.checkpoint?.({version:1,summary});params.onContextPrepared?.(packed,summary);}})){
          if(chunk.type==='tool_calls'){
            for(const call of chunk.toolCalls||[]){const existing=calls.find(item=>item.id===call.id);if(existing&&JSON.stringify(existing)!==JSON.stringify(call))throw new Error('Неоднозначный повтор идентификатора вызова.');if(!existing)calls.push(call);}continue;
          }
          if(chunk.type==='content')content+=chunk.text;else reasoning+=chunk.text;
          if(chunk.type==='content'&&researchSeen&&!tools.length&&!calls.length&&!/^\s*</u.test(content))options.draft?.(content);
          if(chunk.type!=='content'||!deferContent)yield chunk;
        }
        if(!content.trim()&&!calls.length){
          if(emptyRetries>=1)throw new Error('Модель дважды завершила поток без ответа. Выполненные действия сохранены.');
          emptyRetries++;
          emit('model:'+round,'model','retrying',{summary:'Модель вернула пустой ответ · повтор',attempt:emptyRetries+1});
          messages.push({role:'user',content:'Предыдущий поток завершился без видимого ответа. Сформируй финальный ответ пользователю. Используй уже полученные результаты, не повторяй выполненные действия.'});
          reasoning='';options.nextTurn?.('retry');continue;
        }
        break;
      }catch(error){
        checkStop();
        if(isContextOverflow(error)){
          checkpoint();
          if(error instanceof ContextCapacityError&&error.diagnostic)throw error;
          if(contextRetries++>=1){if(researchSeen){options.outcome?.('partial');yield {type:'content',text:partial()};return;}throw error;}
          params={...params,contextPressure:.5};content='';reasoning='';calls.length=0;options.nextTurn?.('retry');
          emit('context-recovery','system','retrying',{summary:'Сокращаю рабочий контекст; результаты действий сохранены',attempt:contextRetries});
          if(researchSeen){finalReason='Доступный контекст ограничен.';tools=[];allowed.clear();messages.push({role:'user',content:'Бюджет контекста ограничен. Заверши по имеющимся фактам со ссылками, без новых инструментов.'});}
          continue;
        }
        if(!(error instanceof OutputLimitError||error instanceof IncompleteStreamError))throw error;
        const nextBudget=error instanceof OutputLimitError?error.nextBudget:undefined;
        if(!nextBudget||continuations>=2){
          // Research, UI validation and unfinished calls must not publish unverified drafts.
          if(!content.trim()||researchSeen||options.presentationExpected||uiAttempted||calls.length||/^\s*<tool_call|<[｜|]DSML/u.test(content))throw error;
          emit('model:'+round,'model','partial',{summary:'Ответ получен не полностью',error:error.message,elapsedMs:Date.now()-turnStarted});
          checkpoint();options.outcome?.('partial');
          yield {type:'content',text:(deferContent?content:'')+'\n\nОтвет неполный. '+error.message};
          return;
        }
        continuations++;outputTokens=nextBudget;
        emit('model:'+round,'model','retrying',{summary:'Повтор незавершённого ответа с большим бюджетом',attempt:continuations+1});
        toolDiagnostic('agent.output_continuation',{attempt:continuations,outputTokens,completedOperations:completedActions.size},secrets);
        // No call from this unfinished turn has been dispatched. Retry exactly
        // that turn, retaining all earlier assistant/tool pairs in messages.
        content='';reasoning='';calls.length=0;options.draft?.('',true);options.nextTurn?.('retry');
      }
    }
    checkStop();
    emit('model:'+round,'model','completed',{summary:calls.length?'Выбран следующий шаг':'Ответ подготовлен',attempt:round+1,elapsedMs:Date.now()-turnStarted});
    if(!calls.length){
      const issues=researchSeen?options.research?.auditAnswer?.(content)||[]:[];
      if(issues.length){
        emit('grounding:'+round,'system','retrying',{summary:'Проверка выводов по прочитанным подтверждениям',error:issues.join('\n')});options.draft?.('',true);
        if(groundingRepairs++<1&&round+1<maxRounds){messages.push({role:'assistant',content},{role:'user',content:'Исправь ответ по результатам проверки: '+issues.join('; ')+'. Используй приоритетную сводку доказательств, процитируй подтверждения, даты и условия. Не делай выводов из отсутствия сведений. Не вызывай новые инструменты.'});finalReason='Проверка вывода по имеющимся доказательствам.';options.nextTurn?.('retry');continue;}
        checkpoint();options.outcome?.('partial');yield {type:'content',text:options.research?.groundedAnswer?.()||partial()};return;
      }
      const gaps=researchSeen?options.research?.needsEvidence?.()||[]:[];
      if(gaps.length&&!finalReason&&evidenceRepairs++<1&&round+1<maxRounds){
        messages.push({role:'assistant',content},{role:'user',content:'Проверка источников ещё неполна: '+gaps.join('; ')+'. Найди и прочитай именно эти сведения в первичной документации. Блог о Python SDK не заменяет проверку HTTP API сервера. Если бюджет или доступ не позволяют, явно отметь непроверенное в полезном частичном ответе.'});options.nextTurn?.('retry');continue;
      }
      if(gaps.length){checkpoint();options.outcome?.('partial');yield {type:'content',text:options.research?.partialAnswer('Не всё подтверждено прочитанной документацией: '+gaps.join('; ')+'.')||partial()};return;}
      if(content.trimStart().startsWith('<tool_call')||content.includes('<｜DSML')||content.includes('<|DSML'))throw new Error('Провайдер вернул текстовый псевдовызов вместо структурированного tool_calls. Инструменты не выполнялись.');
      if((uiAttempted||options.presentationExpected)&&!uiSucceeded&&!extractUIBlocks(content,0).length){
        if(uiRepairs++<1&&round+1<maxRounds){messages.push({role:'assistant',content},{role:'user',content:'Интерактивный интерфейс НЕ создан. Нельзя говорить, что калькулятор или приложение готово, пока dabsteb-ui не вернул ok=true. Исправь и вызови инструмент. Для финансов используй короткий шаблон version:1,template:finance,title,income,expenses:[{label,amount}],saved,targets:[{label,amount}]. Не выдумывай результат выполнения.'});options.nextTurn?.('retry');continue;}
        options.outcome?.('partial');yield {type:'content',text:'Не удалось создать корректный интерактивный ответ. Ничего не выполнялось через файлы или команды. Причина и выполненные попытки сохранены в «Работаю». Можно продолжить задачу или выбрать другую модель.'};return;
      }
      if(deferContent&&content)yield {type:'content',text:content};
      checkpoint();options.outcome?.(gaps.length||failures.size||options.research?.limited?.()||finalReason&&!/достаточн|все.*покрыт|Проверка вывода по имеющимся доказательствам/iu.test(finalReason)?'partial':'completed');
      return;
    }
    if(count+calls.length>Math.min(96,maxRounds*2)){if(researchSeen){finalReason='Достигнут бюджет вызовов инструментов.';options.outcome?.('partial');checkpoint();yield {type:'content',text:partial()};return;}throw new AgentLimitError('Достигнут лимит вызовов инструментов. Выполненные шаги сохранены.');}
    messages.push({role:'assistant',content,tool_calls:calls,...(reasoning?{reasoning_content:reasoning,thinking:reasoning}:{})});
    const appendResults=(...results:ChatMessage[])=>{
      if(!results.length)return;
      messages.push(...results);
      checkpoint();
      // User follow-ups also consume the saved results in transcript order.
      for(const result of results)options.evidence?.(`${result.tool_name}: ${result.content}`);
    };
    const executeCall=async(call:ToolCall,recordResult=appendResults):Promise<AgentResult|undefined>=>{
      if(call.function.name==='dabsteb-ui')uiAttempted=true;
      checkStop();count++;
      const eventId='tool:'+round+':'+call.id;
      const started=Date.now();let args:unknown;let cacheKey='';let attempt=1;
      let result:AgentResult;
      try {
        if(!allowed.has(call.function.name) || !options.tools().some(tool=>tool.function.name===call.function.name))throw new Error('Инструмент не предложен модели или выключен: '+call.function.name);
        args=JSON.parse(call.function.arguments);
        if(!args||typeof args!=='object'||Array.isArray(args))throw new Error('Аргументы инструмента должны быть JSON-объектом.');
        if(['web_search','read_webpage','image_search','video_search'].includes(call.function.name))researchSeen=true;
        cacheKey=call.function.name+':'+(call.function.name==='create_file'&&typeof (args as Record<string,unknown>).path==='string'?String((args as Record<string,unknown>).path).replaceAll('\\','/').toLowerCase():JSON.stringify(Object.fromEntries(Object.entries(args).sort(([a],[b])=>a.localeCompare(b)))));
        attempt=(failures.get(cacheKey)||0)+1;
        emit(eventId,'tool',attempt>1?'retrying':'running',{summary:toolLabels[call.function.name]||'Выполнение действия',tool:call.function.name,arguments:args,attempt});
        if(!options.execution)options.event?.('action',toolLabels[call.function.name]||call.function.name);
        // A digest is only needed for cross-run mutation receipts. Awaiting a
        // hash on each read could reorder dispatch before the settings check.
        let digest:string|undefined;
        if(call.function.name==='create_file'||call.function.name==='run_command'){
          const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(cacheKey));
          digest=[...new Uint8Array(hash)].map(value=>value.toString(16).padStart(2,'0')).join('');
          checkStop();
          if(!options.tools().some(tool=>tool.function.name===call.function.name))throw new Error('Инструмент выключен: '+call.function.name);
        }
        const restored=digest?restoredActions.get(digest):undefined;
        // Keep the path-only receipt key for recovery across runs. Within a run
        // only the exact original content can reuse a successful create receipt.
        const action=completedActions.get(cacheKey);
        const fileContent=call.function.name==='create_file'?(args as Record<string,unknown>).content:undefined;
        const cached=retrievalCache.get(cacheKey)||action?.result;
        if(action&&call.function.name==='create_file'&&action.fileContent!==fileContent){
          result={ok:false,text:'Конфликт: файл уже создан с другим содержимым. Повторная запись не выполнялась.'};
        }
        else if(cached){result=cached;toolDiagnostic('tool.cached',{name:call.function.name,id:call.id},secrets);}
        else if(restored){result=options.verifyCommitted?await options.verifyCommitted(call.function.name,args as Record<string,unknown>,restored):{ok:false,halt:true,text:'Эта изменяющая операция уже выполнена в предыдущем запуске. Повтор не выполнялся: необходимо проверить текущее состояние.'};}
        else{
          result=await options.execute(call.function.name,args as Record<string,unknown>);
          if(result.ok&&['web_search','read_webpage'].includes(call.function.name))retrievalCache.set(cacheKey,result);
          if(result.ok&&['run_command','create_file','run_python'].includes(call.function.name)){
            completedActions.set(cacheKey,{result,fileContent:typeof fileContent==='string'?fileContent:undefined});
            if(digest)options.commit?.({key:digest,tool:call.function.name as CommittedOperation['tool'],result:{ok:true,text:result.text},timestamp:Date.now()});
          }
        }
      } catch(error){checkStop();result={ok:false,text:error instanceof Error?error.message:String(error)};}
      if(params.signal?.aborted&&!(result.ok&&['create_file','run_command'].includes(call.function.name)))params.signal.throwIfAborted();
      const text=JSON.stringify({ok:result.ok,result:result.text.slice(0,40000)});
      if(call.function.name==='dabsteb-ui'&&result.ok)uiSucceeded=true;
      recordResult({role:'tool',tool_call_id:call.id,tool_name:call.function.name,content:text});
      emit(eventId,'tool',result.ok?'completed':result.halt?'stopped':'error',{summary:toolLabels[call.function.name]||'Действие',tool:call.function.name,arguments:args,result:result.ok?result.text:undefined,error:!result.ok?result.text:undefined,attempt,elapsedMs:Date.now()-started});
      if(!options.execution)options.event?.('observation',`${toolLabels[call.function.name]||call.function.name} · ${result.ok?'завершено':'ошибка'}`);
      toolDiagnostic('tool.result',{round,id:call.id,name:call.function.name,ok:result.ok,characters:result.text.length},secrets);
      checkStop();
      if(result.halt)return result;
      const signature=cacheKey||call.function.name+':'+call.function.arguments;
      if(!result.ok){
        failureLog.push(`${++failureNumber}. ${call.function.name} · ${JSON.stringify(args)} → ${result.text}`);if(failureLog.length>12)failureLog.shift();
        if(researchSeen&&/бюджет|достаточно|лимит.{0,20}поиск/iu.test(result.text))finalReason=result.text.slice(0,250);
        const category=call.function.name+'\0'+result.text.split('\n',1)[0].split(':',1)[0];
        const repeatsByCategory=(failureCategories.get(category)||0)+1;
        failureCategories.set(category,repeatsByCategory);
        failures.set(signature,(failures.get(signature)||0)+1);
        const identical=failures.get(signature)!>=3;
        if(identical||repeatsByCategory>=3){
          const summary=identical?'Инструмент завершился ошибкой три раза.':'Ошибка инструмента повторилась с изменёнными аргументами.';
          const details=[summary,...failureLog].join('\n');
          emit('repair-limit','system','error',{summary,error:details});
          checkpoint();
          throw new AgentRepairError(details);
        }
      }
      else {
        failures.delete(signature);
        for(const category of failureCategories.keys())if(category.startsWith(call.function.name+'\0'))failureCategories.delete(category);
        if(call.function.name==='dabsteb-ui')for(const key of failures.keys())if(key.startsWith('dabsteb-ui:'))failures.delete(key);
        repeats.set(signature,(repeats.get(signature)||0)+1);
        if(repeats.get(signature)!>=4)throw new AgentLimitError('Действие повторяется без прогресса. Выполнение остановлено; результаты сохранены.');
      }
      return;
    };
    let halted:AgentResult|undefined;
    const readOnly=new Set(['read_file','list_files','local_search','read_attachment','list_attachments','read_webpage','calculate']);
    if(options.parallelReads!==false&&calls.length>1&&calls.every(call=>readOnly.has(call.function.name))){
      // Only bounded independent reads/local calculations run together. A batch
      // containing a write, command, discovery or search is executed in order.
      for(let i=0;i<calls.length;){
        // Retry calls in order once a failure is known, so a later member of
        // the batch cannot begin while the last permitted attempt is running.
        const width=failures.size?1:3;
        // Ollama associates same-name results by position, without tool_call_id.
        const ordered:ChatMessage[]=[];
        const batch=await Promise.allSettled(calls.slice(i,i+width).map((call,index)=>
          executeCall(call,reply=>{ordered[index]=reply;})));
        appendResults(...ordered.filter(Boolean));
        const failed=batch.find((result):result is PromiseRejectedResult=>result.status==='rejected');
        if(failed)throw failed.reason;
        halted=batch.find((result):result is PromiseFulfilledResult<AgentResult>=>result.status==='fulfilled'&&!!result.value)?.value;
        if(halted)break;
        i+=width;
      }
    }else for(const call of calls){halted=await executeCall(call);if(halted)break;}
    if(halted){options.outcome?.(halted.ok?'partial':'stopped');options.nextTurn?.('tool');yield {type:'content',text:halted.text.length<=600?halted.text:'Выполнение остановлено. Уже выполненные действия и подробности сохранены в разделе «Работаю».'};return;}
    options.nextTurn?.('tool');
  }
  }catch(error){
    if(error instanceof AgentRepairError){
      checkStop();
      options.outcome?.('error');
      throw error;
    }
    if(!researchSeen||userSignal?.aborted)throw error;
    finalReason=errorMessage(error);
    emit('research-limit','system','partial',{summary:'Исследование завершено по сохранённым материалам',error:finalReason});
    if(options.research?.finalAnswer&&!params.signal?.aborted){const answer=await options.research.finalAnswer(params);if(answer){options.outcome?.(answer.status);yield {type:'content',text:answer.text};checkpoint();return;}}
    checkpoint();options.outcome?.('partial');yield {type:'content',text:partial()};return;
  }
  if(researchSeen){if(options.research?.finalAnswer){const answer=await options.research.finalAnswer(params);if(answer){options.outcome?.(answer.status);yield {type:'content',text:answer.text};checkpoint();return;}}checkpoint();options.outcome?.('partial');yield {type:'content',text:partial()};return;}
  throw new AgentLimitError(`Достигнут лимит ${maxRounds} запросов агентного цикла. Выполненные шаги сохранены. Можно продолжить отдельным запросом.`);
}
