import * as native from './coding-native';
import type {ActivityStep} from './types';

interface RunOptions {
  root:string;
  signal:AbortSignal; approve:(ticket:native.CommandTicket)=>Promise<boolean>;
  event:(kind:ActivityStep['kind'],text:string)=>void; output:(text:string)=>void;
  checkEnabled?:()=>void;
}
export interface ApprovedCommandOptions extends RunOptions {
  command:string; shell:native.CommandShell; scope:native.CommandScope;
}

export function executeApprovedCommand(options:ApprovedCommandOptions) {
  return executeTicket(options, () => native.codePrepareCommand(options.root,options.command,options.shell,options.scope,60));
}

export function executeApprovedPython(options:RunOptions, request:native.PythonRequest) {
  return executeTicket(options, () => native.codePreparePython(options.root,request));
}

// Both the legacy planner and native tool calls use the same Rust grants and runtime.
async function executeTicket(options:RunOptions, prepare:()=>Promise<native.CommandTicket>) {
  const {signal,event,output,approve}=options;
  const check=()=>{signal.throwIfAborted();options.checkEnabled?.();};
  check();
  const ticket=await prepare();
  const python=ticket.operation==='run_python';
  const label=python?'Python (Docker)':ticket.command;
  try {
    check();
    if(ticket.needsApproval){
      event('action',`Ожидается подтверждение: ${ticket.scope}/${ticket.shell}\n${ticket.command}`);
      if(!await approve(ticket)){await native.codeApproveCommand(ticket.id,false);return {declined:true,interrupted:false,ok:false,text:'Команда отклонена и не выполнялась.'};}
      check();await native.codeApproveCommand(ticket.id,true);
    }
    check();
  }catch(error){await native.codeApproveCommand(ticket.id,false).catch(()=>{});throw error;}
  const id=crypto.randomUUID();let live='';let reported=false;
  const cancel=()=>{void native.codeCancel(id).catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  try {
    check();event('action',`Выполняется (${ticket.scope}/${ticket.shell}): ${ticket.command}`);output('');
    const result=await native.codeRun(ticket.root,id,ticket.command,ticket.timeout,chunk=>{if(!signal.aborted){live=(live+chunk.text).slice(-32000);output(live);}},ticket.id);
    if(result.status!=='completed')signal.throwIfAborted();
    const files=result.files||[];
    const report=`${python?'Запуск':'Команда'}: ${label}\nСреда: ${ticket.scope}/${ticket.shell}\nСтатус: ${result.status}; код: ${result.code??'—'}\nstdout:\n${result.stdout.slice(-12000)}\nstderr:\n${result.stderr.slice(-8000)}`
      +(files.length?`\nПроверены и сохранены в чате: ${files.map(file=>file.name).join(', ')}. При необходимости используй read_python_artifact для чтения UTF-8. Если задача выполнена, верни итог.`:'')
      +(result.truncated?'\nВывод ограничен по объёму.':'');
    event('observation',report);reported=true;
    return {declined:false, interrupted:python?result.status==='cancelled':result.status!=='completed', ok:result.status==='completed'&&result.code===0, text:report, files};
  } finally {
    signal.removeEventListener('abort',cancel);
    if(!reported){await native.codeApproveCommand(ticket.id,false).catch(()=>{});if(live)event('observation','Незавершённая команда, частичный вывод:\n'+live);}
  }
}

export async function executeApprovedFile(options:Omit<ApprovedCommandOptions,'command'|'shell'|'scope'|'output'> & {path:string;content:string}) {
  const check=()=>{options.signal.throwIfAborted();options.checkEnabled?.();};
  check();
  const ticket=await native.prepareNativeFile(options.root,options.path,options.content);
  let consumed=false;
  try {
    check();
    if(ticket.needsApproval){
      options.event('action','Ожидается подтверждение создания файла');
      if(!await options.approve(ticket))return {ok:false,halt:true,text:'Создание файла отклонено. Файл не создавался.'};
      check();await native.codeApproveCommand(ticket.id,true);
    }
    check();options.event('action','Записываю и проверяю файл');
    const receipt=await native.writeNativeFile(ticket.root,ticket.id);consumed=true;
    // The OS write is committed. Return its evidence even if cancellation just arrived.
    return {ok:receipt.Verified,text:JSON.stringify(receipt)};
  } finally {if(!consumed)await native.codeApproveCommand(ticket.id,false).catch(()=>{});}
}
