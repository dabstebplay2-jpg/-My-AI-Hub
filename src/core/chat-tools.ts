import {executeTool, type ToolArgs, type ToolResult} from './tools';
import {invoke} from '@tauri-apps/api/core';
import {resolveFilePath} from './native';
import type {AppSettings, ToolName} from './types';
import type {ToolDefinition} from './providers/openai-compatible';
import type {AgentResult} from './tool-agent';
import type {CommandScope, CommandShell, PythonRequest} from './coding-native';
import type {Attachment} from './providers/openai-compatible';
import {attachmentId,readAttachment} from './documents';
import {parseUIJSON,DYNAMIC_UI_PROMPT,evaluateUI,type UIDocument} from './dynamic-ui';
import {analyzeIntent} from './intent';
import {responseAssets,validateUIAssets,type ResponseAsset} from './response-assets';
import type {WebPolicy} from './web-intent';

const string={type:'string',minLength:1,maxLength:4096};
function definition(name:string,description:string,properties:Record<string,unknown>,required=Object.keys(properties)):ToolDefinition {
  return {type:'function',function:{name,description,parameters:{type:'object',properties,required,additionalProperties:false}}};
}
type PythonEnvironment = PythonRequest['environment'];
function pythonDefinition(environments:PythonEnvironment[]):ToolDefinition {
  const description='Execute Python 3.12 in a fresh Docker container without network or host mounts. Refer to approved relative project paths as input/<path>. Save named artifacts to output/<name>. Artifacts survive in the chat only. Do not start another container to read a previous output.';
  return definition('run_python',description+(environments.includes('data')?' Use environment=data for openpyxl, pandas, Pillow or matplotlib.':' Only the standard library is available.'),{
    code:{type:'string',minLength:1,maxLength:12000},
    inputs:{type:'array',items:{type:'string',minLength:1,maxLength:240},maxItems:8},
    outputs:{type:'array',items:{type:'string',minLength:1,maxLength:240},maxItems:8},
    timeout:{type:'integer',minimum:1,maximum:90},
    environment:{type:'string',enum:environments},
  },['code']);
}
const definitions:ToolDefinition[]=[
  definition('list_files','List the real contents of a local directory. Use this to inspect folders; never invent filenames. Absolute Windows paths are accepted.',{path:string}),
  definition('read_file','Read an existing local UTF-8 text file (up to 1 MB).',{path:string}),
  definition('local_search','Search text in local files under a directory.',{query:string,path:string},['query']),
  definition('read_webpage','Read relevant excerpts from a public HTTP(S) page. Optional focus selects the facts needed; the full extraction is archived, not sent into the model context.',{url:string,focus:string},['url']),
  definition('web_search','Find web sources for a question.',{queries:{type:'array',items:string,minItems:1,maxItems:5}}),
  definition('image_search','Search existing real images (not generation). Returns image URLs, source pages and metadata. Never invent covers.',{queries:{type:'array',items:string,minItems:1,maxItems:3}}),
  definition('video_search','Search real public videos and trailers with original source links. Official status is only claimed when verified.',{queries:{type:'array',items:string,minItems:1,maxItems:3}}),
  definition('calculate','Evaluate a mathematical expression using the local calculator.',{expression:string}),
  definition('list_attachments','List the attached documents available in this conversation. These are primary sources, not Internet pages.',{}),
  definition('read_attachment','Read numbered fragments of an attached document. Use the returned next offset until the relevant sections are read. Cite fragment IDs and page numbers.',{attachment:string,start:{type:'integer',minimum:1,maximum:10000},count:{type:'integer',minimum:1,maximum:6}},['attachment']),
  definition('dabsteb-ui','Display a validated interactive answer INSIDE the chat. Pass the version 1 DabsteB JSON schema as document (a JSON string). No files, commands, JavaScript or network are executed. Use only for useful interactive answers, not greetings.',{document:{type:'string',minLength:2,maxLength:60000}}),
  definition('discover_tools','Discover enabled capabilities: files, web (search/read), media (images/video), interactive UI, documents, compute (calculator). This never grants permissions or enables disabled tools.',{group:{type:'string',enum:['files','web','media','interactive','documents','compute']}}),
  definition('create_file','Create a NEW UTF-8 local file using native file IO and host permission checks. Never overwrites existing files. Content is literal data, not a shell command.',{path:string,content:{type:'string',maxLength:1048576}}),
  definition('run_command','Run a PowerShell or CMD command through native permission checks. sandbox is isolated Docker /workspace WITHOUT network. Real Windows files require host scope. Never overwrite/delete files without an explicit user request. A refusal ends the task.',{command:{type:'string',minLength:1,maxLength:8000},shell:{type:'string',enum:['powershell','cmd']},scope:{type:'string',enum:['host','sandbox']}}),
  pythonDefinition(['standard','data']),
  definition('read_python_artifact','Read the latest generated UTF-8 artifact with this exact name from the current chat. It does not open Windows files or launch another container.',{name:{type:'string',minLength:1,maxLength:240}}),
];

export interface ChatToolRuntime {
  isolatedFiles?:import('./real-model-boundary').IsolatedFileTools;
  assets?:()=>ResponseAsset[];
  settings:()=>AppSettings; directory:string|null; signal:AbortSignal;
  mode:'chat'|'goal'|'plan'; regenerate:boolean; searchEnabled:boolean;
  searchCompleted?:boolean;
  fileWordRange?:{min:number;max:number};
  searchMode?:import('./research/types').ResearchMode;
  search?:(queries:string[])=>Promise<ToolResult>;
  readPage?:(url:string,focus?:string)=>Promise<ToolResult>;
  readOnlyResearch?:boolean;
  localTask?:boolean;
  webForbidden?:boolean;
  webPolicy?:WebPolicy;
  interactiveResponse?:boolean;
  attachments?:Attachment[];
  presentUI?:(document:UIDocument)=>void;
  groups?:Set<CapabilityGroup>;
  describe?:(text:string)=>void;
  command:(command:string,shell:CommandShell,scope:CommandScope)=>Promise<AgentResult>;
  createFile?:(path:string,content:string)=>Promise<AgentResult>;
  python?:(request:PythonRequest)=>Promise<AgentResult>;
  pythonEnvironments?:PythonEnvironment[];
  pythonOutputs?:()=>import('./coding').PythonFile[];
  result?:(result:ToolResult)=>void;
}
export type CapabilityGroup='files'|'web'|'media'|'interactive'|'documents'|'compute'|'discovery';
const groupFor=(name:string):CapabilityGroup=>['create_file','run_command','run_python','read_python_artifact','read_file','list_files','local_search'].includes(name)?'files':['web_search','read_webpage'].includes(name)?'web':['image_search','video_search'].includes(name)?'media':['read_attachment','list_attachments'].includes(name)?'documents':name==='dabsteb-ui'?'interactive':name==='calculate'?'compute':'discovery';
export function selectCapabilityGroups(text:string,hasAttachments:boolean):Set<CapabilityGroup>{
  return new Set(analyzeIntent(text,[],undefined,{attachments:hasAttachments}).groups);
}
export interface CapabilityStatus {available:boolean;code:string;reason:string}
/** Only query local image tags when a turn can actually offer Python. No pulls or engine startup. */
export async function preparePythonTools(runtime:ChatToolRuntime):Promise<void> {
  if(runtime.pythonEnvironments || !runtime.python || runtime.isolatedFiles ||
      runtime.groups && !runtime.groups.has('files') || runtime.settings().terminalEnabled===false ||
      runtime.interactiveResponse || runtime.readOnlyResearch || runtime.regenerate || runtime.mode==='plan')return;
  runtime.signal.throwIfAborted();
  runtime.pythonEnvironments=await invoke<PythonEnvironment[]>('code_python_environments').catch(()=>[]);
  runtime.signal.throwIfAborted();
}
function availability(def:ToolDefinition,runtime:ChatToolRuntime):CapabilityStatus{
  const name=def.function.name;
  const blocked=(code:string,reason:string):CapabilityStatus=>({available:false,code,reason});
  const allowed:CapabilityStatus={available:true,code:'available',reason:'Доступен'};
  if(runtime.isolatedFiles){
    return name==='read_file'||name==='list_files'||name==='create_file'&&runtime.isolatedFiles.create&&runtime.mode==='chat'&&!runtime.regenerate
      ?allowed:blocked('isolated_scope','Инструмент запрещён в изолированном тесте.');
  }
  const settings=runtime.settings();
  if(runtime.webForbidden&&['web_search','read_webpage','image_search','video_search'].includes(name))return blocked(runtime.webPolicy?.forbidden?runtime.webPolicy.reason:'web_off',runtime.webPolicy?.forbidden?'Веб запрещён инструкцией пользователя'+(runtime.webPolicy.messageIndex!==undefined?` в сообщении ${runtime.webPolicy.messageIndex+1}`:'')+'.':'Поиск выключен для этого сообщения (Off).');
  if(name==='dabsteb-ui')return runtime.interactiveResponse===false?blocked('interactive_not_requested','Запрошено обычное представление ответа. Для статического графика используй dabsteb-response; интерактивный калькулятор не запрошен.'):settings.dynamicUIEnabled!==false&&!!runtime.presentUI?allowed:blocked('interactive_disabled','Интерактивные ответы выключены или недоступны.');
  if(['read_attachment','list_attachments'].includes(name))return runtime.attachments?.length?allowed:blocked('no_attachments','В чате нет вложений.');
  if(name==='discover_tools')return allowed;
  if(name==='read_python_artifact')return runtime.pythonOutputs?.().length?allowed:blocked('no_python_outputs','В чате пока нет артефактов Python.');
  if(['create_file','run_command','run_python'].includes(name)){
    if(runtime.interactiveResponse||runtime.readOnlyResearch||runtime.regenerate||runtime.mode==='plan')return blocked('read_only','Запись и выполнение кода запрещены в текущем режиме.');
    if(settings.terminalEnabled===false||name!=='run_python'&&!settings.enabledTools.create_file)return blocked('disabled_setting','Выполнение команд или создание файлов выключено в настройках.');
    if(name==='run_python'&&!runtime.python)return blocked('desktop_required','Python доступен в desktop-приложении с Docker Desktop.');
    if(name==='run_python'&&!runtime.pythonEnvironments?.length)return blocked('python_unavailable','Проверьте Docker Desktop и наличие образов python:3.12-slim или dd-execution:3.');
    return allowed;
  }
  if(['web_search','image_search','video_search'].includes(name)&&!runtime.searchEnabled)return runtime.searchCompleted?blocked('search_completed','Первоначальный поиск уже выполнен; результат передан модели. Чтение страниц доступно отдельно.'):blocked('search_disabled','Поиск недоступен в текущем запуске.');
  return settings.enabledTools[name as ToolName]===true?allowed:blocked('disabled_setting','Инструмент выключен в настройках → Инструменты.');
}
// One catalog owns the schema, availability, validation, permission class and executor.
export function chatCapabilities(runtime:ChatToolRuntime){
  return definitions.map(original=>{
    const def=original.function.name==='run_python'?pythonDefinition(runtime.pythonEnvironments??[]):original;
    return {id:def.function.name,title:def.function.description,group:groupFor(def.function.name),permission:['create_file','run_command','run_python'].includes(def.function.name)?'native-approval':'read-only-or-local',definition:def,status:()=>availability(def,runtime),available:()=>availability(def,runtime).available,execute:async(args:Record<string,unknown>)=>{
      runtime.signal.throwIfAborted();
      const status=availability(def,runtime);
      if(!status.available)throw new Error('Инструмент выключен или запрещён: '+def.function.name+'. '+status.reason);
      if(runtime.groups&&!runtime.groups.has(groupFor(def.function.name)))throw new Error('Инструмент запрещён до выбора группы через discover_tools: '+def.function.name);
      validate(def.function.name,args);
      return dispatchChatTool(def.function.name,args,runtime);
    }};
  });
}
export function chatCapabilityDiagnostics(runtime:ChatToolRuntime){
  return chatCapabilities(runtime).map(tool=>({id:tool.id,group:tool.group,permission:tool.permission,...tool.status(),selected:!runtime.groups||runtime.groups.has(tool.group)}));
}
export function chatToolDefinitions(runtime:ChatToolRuntime):ToolDefinition[] {
  return chatCapabilities(runtime).filter(tool=>tool.available()&&(!runtime.groups||runtime.groups.has(tool.group))).map(tool=>tool.definition);
}

function validate(name:string,args:Record<string,unknown>):void {
  const schema=definitions.find(tool=>tool.function.name===name)?.function.parameters;
  if(!schema)throw new Error('Неизвестный инструмент: '+name);
  const properties=schema.properties as Record<string,{type:string;minLength?:number;maxLength?:number;enum?:string[];minItems?:number;maxItems?:number;minimum?:number;maximum?:number;items?:{maxLength?:number}}>;
  for(const key of schema.required as string[])if(!Object.hasOwn(args,key))throw new Error('Не указан обязательный аргумент: '+key);
  for(const [key,value] of Object.entries(args)){
    if(!Object.hasOwn(properties,key))throw new Error('Неизвестный аргумент: '+key);
    const spec=properties[key];
    if(spec.type==='integer'&&(typeof value!=='number'||!Number.isSafeInteger(value)||value<(spec.minimum??0)||value>(spec.maximum??10000)))throw new Error('Некорректное целое число: '+key);
    if(spec.type==='string'&&(typeof value!=='string'||value.length<(spec.minLength??0)||value.length>(spec.maxLength??4096)||value.includes('\0')||spec.enum&&!spec.enum.includes(value)))throw new Error(`Некорректный аргумент: ${key}. Нужна строка ${spec.minLength??0}–${spec.maxLength??4096} символов без NUL${spec.enum?'; допустимо: '+spec.enum.join(', '):''}. Для содержимого файла используй create_file, а не длинную команду.`);
    if(spec.type==='array'&&(!Array.isArray(value)||value.length<(spec.minItems??0)||value.length>(spec.maxItems??5)||value.some(item=>typeof item!=='string'||!item.trim()||item.includes('\0')||item.length>(spec.items?.maxLength??4096))))throw new Error('Некорректный массив: '+key);
  }
}

export async function executeChatTool(name:string,args:Record<string,unknown>,runtime:ChatToolRuntime):Promise<AgentResult> {
  const capability=chatCapabilities(runtime).find(tool=>tool.id===name);
  if(!capability)throw new Error('Неизвестный инструмент: '+name);
  return capability.execute(args);
}
async function dispatchChatTool(name:string,args:Record<string,unknown>,runtime:ChatToolRuntime):Promise<AgentResult> {
  const isolated=runtime.isolatedFiles;
  if(isolated){
    const path=args.path as string;
    if(name==='list_files')return {ok:true,text:JSON.stringify(await isolated.list(path))};
    if(name==='read_file')return {ok:true,text:'Файл '+path+'\n\n'+await isolated.read(path)};
    if(name==='create_file'&&isolated.create){
      const length=await isolated.create(path,args.content as string);
      return {ok:true,text:JSON.stringify({path,length,verified:true})};
    }
    throw new Error('Инструмент запрещён в изолированном тесте.');
  }
  if(name==='discover_tools'){
    const group=args.group as CapabilityGroup;
    runtime.groups?.add(group);
    if(group==='files')await preparePythonTools(runtime);
    const tools=chatCapabilities(runtime).filter(tool=>tool.group===group);
    const enabled=tools.filter(tool=>tool.available()).map(tool=>tool.definition);
    if(!enabled.length)return {ok:false,text:JSON.stringify({group,tools:[],unavailable:tools.map(tool=>({id:tool.id,...tool.status()}))})};
    return {ok:true,text:JSON.stringify(enabled)};
  }
  if(name==='list_attachments')return {ok:true,text:JSON.stringify(runtime.attachments?.map((file,index)=>({id:attachmentId(file,index),name:file.name,error:file.error,pages:file.document?.pages,fragments:file.document?.fragments.length,warnings:file.document?.warnings})))};
  if(name==='read_attachment')return {ok:true,text:readAttachment(runtime.attachments||[],args.attachment as string,args.start as number|undefined,args.count as number|undefined)};
  if(name==='dabsteb-ui'){
    let document:UIDocument;
    try{document=parseUIJSON(args.document as string);}catch(error){return {ok:false,text:(error instanceof Error?error.message:'Некорректная схема')+'\nИнтерфейс не показан. Исправь документ: корневые поля version,title,state,computed,components. Не добавляй display, layout, script. Все отображаемые узлы должны быть в components. computed ссылается на имена, например income-expenses; {{имя}} допускается только в text. Для живых итогов и графиков используй {"ref":"balance"}, не постоянные числа.\n'+DYNAMIC_UI_PROMPT};}
    validateUIAssets(document,runtime.assets?.()||responseAssets(runtime.attachments));
    runtime.presentUI!(document);
    return {ok:true,text:'Интерактивный ответ «'+document.title+'» показан в сообщении и сохранён в истории. Проверенные начальные значения: '+JSON.stringify(evaluateUI(document,{}))+'. Не печатай JSON повторно. Кратко поясни пользователю, какие значения можно менять; числовые итоги бери из проверенных значений. Файл не создавался.'};
  }
  if(!runtime.localTask&&['web_search','read_webpage','image_search','video_search'].includes(name))runtime.readOnlyResearch=true;
  if(name==='web_search'&&runtime.search){const result=await runtime.search(args.queries as string[]);runtime.signal.throwIfAborted();runtime.result?.(result);return result;}
  if(name==='read_webpage'&&runtime.readPage){const result=await runtime.readPage(args.url as string,args.focus as string|undefined);runtime.signal.throwIfAborted();runtime.result?.(result);return result;}
  if(name==='read_python_artifact'){
    const file=runtime.pythonOutputs?.().find(item=>item.name===args.name);
    if(!file)return {ok:false,text:'Артефакт с таким именем не найден в этом чате.'};
    try{
      const bytes=Uint8Array.from(atob(file.base64),character=>character.charCodeAt(0));
      const value=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
      if(value.includes('\0'))throw new Error('binary');
      return {ok:true,text:value.slice(0,12000)+(value.length>12000?'\n[Дальнейший текст доступен в скачанном файле.]':'')};
    }catch{return {ok:false,text:'Это двоичный артефакт. Его можно скачать в панели «Артефакты».'};}
  }
  if(name==='run_python'){
    const environment=(args.environment??runtime.pythonEnvironments?.[0]) as PythonEnvironment;
    if(!runtime.pythonEnvironments?.includes(environment))throw new Error(environment==='data'
      ? 'Не найден dd-execution:3. Выполните в корне проекта: docker build --platform linux/amd64 -t dd-execution:3 docker/python-data'
      : 'Не найден python:3.12-slim. Выполните docker pull python:3.12-slim');
    const request:PythonRequest={code:args.code as string,inputs:(args.inputs??[]) as string[],outputs:(args.outputs??[]) as string[],timeout:(args.timeout??45) as number,environment};
    if(!request.code.trim())throw new Error('Код Python не может быть пустым.');
    return runtime.python!(request);
  }
  if(name==='run_command'){
    if(!(args.command as string).trim())throw new Error('Команда не может быть пустой.');
    return runtime.command(args.command as string,args.shell as CommandShell,args.scope as CommandScope);
  }
  if(name==='create_file'){
    if(runtime.fileWordRange){
      const count=(args.content as string).trim()?(args.content as string).trim().split(/\s+/u).length:0;
      if(count<runtime.fileWordRange.min||count>runtime.fileWordRange.max)return {ok:false,text:`Файл НЕ создавался: в content ${count} слов, требуется ${runtime.fileWordRange.min}–${runtime.fileWordRange.max}. Подготовь полный исправленный текст в content и повтори структурированный create_file.`};
    }
    const file=await resolveFilePath(args.path as string,runtime.directory);
    runtime.signal.throwIfAborted();
    runtime.describe?.(`Запрошено создание нового файла: ${file}\nСодержимое: ${(args.content as string).trim()?(args.content as string).trim().split(/\s+/u).length:0} слов. Запись ещё не выполнялась; применяется нативная политика разрешений.`);
    if(!runtime.createFile)throw new Error('Нативная запись файла недоступна в этом окружении.');
    return runtime.createFile(file,args.content as string);
  }
  const result=await executeTool(name as ToolName,args as unknown as ToolArgs[ToolName],runtime.directory,runtime.settings(),runtime.signal);
  runtime.signal.throwIfAborted();runtime.result?.(result);
  return result;
}
