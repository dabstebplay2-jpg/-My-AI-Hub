import {expect,it,vi} from 'vitest';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs';
import {execFile} from 'node:child_process';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {streamToolAgent} from './tool-agent';
import {chatToolDefinitions,executeChatTool,type ChatToolRuntime} from './chat-tools';
import {getToolDiagnostics} from './tool-diagnostics';
import {DEFAULT_SETTINGS} from './types';
import type {ReasoningCapability} from './reasoning';
import {executeApprovedFile} from './approved-command';
import * as nativeCommands from './coding-native';

// The live check uses the production dispatcher and provider transport; only the
// desktop FS bridge is replaced with real Node filesystem calls in the test runner.
vi.mock('./native',async original=>({...await original<object>(),
  request:(url:string,options:RequestInit)=>fetch(url,options),
  resolveFilePath:async(file:string,directory:string|null)=>path.win32.resolve(directory||'.',file),
}));
vi.mock('@tauri-apps/plugin-fs',async original=>({...await original<object>(),readDir:vi.fn(async(folder:string)=>{
  const {readdir}=await import('node:fs/promises');
  return (await readdir(folder,{withFileTypes:true})).map(entry=>({name:entry.name,isDirectory:entry.isDirectory(),isFile:entry.isFile(),isSymlink:entry.isSymbolicLink()}));
})}));
vi.mock('./coding-native',()=>({codePrepareCommand:vi.fn(),codeApproveCommand:vi.fn(),codeRun:vi.fn(),codeCancel:vi.fn(),prepareNativeFile:vi.fn(),writeNativeFile:vi.fn()}));

it.skipIf(!process.env.DABSTEB_LIVE_OLLAMA)('Qwen gets an isolated directory listing through native tool_calls and answers from it',async()=>{
  const folder=mkdtempSync(path.join(tmpdir(),'dabsteb-ollama-test-'));
  const marker=`tool-audit-${crypto.randomUUID()}.txt`;
  const markerPath=path.join(folder,marker);
  const endpoint='http://localhost:11434/api/chat';
  const model=process.env.DABSTEB_OLLAMA_MODEL||'qwen3.5:9b-q4_K_M';
  const capability:ReasoningCapability={providerId:'ollama',model,endpoint,adapter:'ollama',choices:[{id:'off',label:'Off',value:false}],source:'https://docs.ollama.com/capabilities/thinking'};
  const settings={...structuredClone(DEFAULT_SETTINGS),terminalEnabled:false};
  const signal=AbortSignal.timeout(180000);
  const evidence:string[]=[];
  const runtime:ChatToolRuntime={settings:()=>settings,directory:folder,signal,mode:'chat',regenerate:false,searchEnabled:false,command:async()=>{throw new Error('Commands disabled in this audit');}};
  let answer='';
  try {
    writeFileSync(markerPath,'Temporary tool calling audit marker.\n',{flag:'wx'});
    const expected=readdirSync(folder);
    for await(const chunk of streamToolAgent({endpoint,protocol:'ollama',providerId:'ollama',model,signal,reasoning:{capability,choice:'off'},messages:[
      {role:'system',content:'Use the provided API tools to inspect local files. Before answering the contents of a directory you MUST call list_files. Never guess names. Then list the exact filenames from the tool result. Do not use XML or textual tool calls.'},
      {role:'user',content:'Какие файлы сейчас находятся в текущей рабочей папке? Получи список через инструмент и перечисли точные имена.'},
    ]},{tools:()=>chatToolDefinitions(runtime),execute:(name,args)=>executeChatTool(name,args,runtime),evidence:text=>evidence.push(text)}))if(chunk.type==='content')answer+=chunk.text;
    expect(evidence.some(text=>text.startsWith('list_files:')&&text.includes(marker))).toBe(true);
    expect(answer).toContain(marker);
    const logs=getToolDiagnostics();
    expect(logs.some(entry=>entry.event==='provider.response'&&JSON.stringify(entry.data).includes('list_files'))).toBe(true);
    mkdirSync('artifacts',{recursive:true});
    writeFileSync('artifacts/tool-calling-live.json',JSON.stringify({model,endpoint,folder,temporaryMarker:marker,expected,answer,evidence,diagnostics:logs,fsBridge:'Real Node fs behind the production Tauri FS adapter mock',passed:true},null,2));
  }finally{if(existsSync(markerPath))unlinkSync(markerPath);rmdirSync(folder);}
},190000);

it.skipIf(!process.env.DABSTEB_LIVE_OLLAMA)('Qwen creates a real TXT with a 200–300 word story using structured create_file and approved execution',async()=>{
  const folder=mkdtempSync(path.join(tmpdir(),'dabsteb-ollama-test-'));const filename=`story-audit-${crypto.randomUUID()}.txt`;const file=path.join(folder,filename);
  const endpoint='http://localhost:11434/api/chat';const model=process.env.DABSTEB_OLLAMA_MODEL||'qwen3.5:9b-q4_K_M';
  const capability:ReasoningCapability={providerId:'ollama',model,endpoint,adapter:'ollama',choices:[{id:'off',label:'Off',value:false},{id:'on',label:'On',value:true}],source:'local /api/show: thinking.values=[false,true]'};
  const settings=structuredClone(DEFAULT_SETTINGS);const signal=AbortSignal.timeout(180000);
  const approve=vi.fn(async()=>true),event=vi.fn();let approved=false,pendingContent='';
  vi.mocked(nativeCommands.prepareNativeFile).mockImplementation(async(root,target,content)=>{
    expect(root).toBe(folder);expect(target).toBe(file);pendingContent=content;
    return {id:'live-audit-grant',root,command:`Создать ${target}`,operation:'create_file',shell:'powershell',scope:'host',timeout:60,needsApproval:true,approved:false};
  });
  vi.mocked(nativeCommands.codeApproveCommand).mockImplementation(async(id,allow)=>{expect(id).toBe('live-audit-grant');approved=allow;});
  vi.mocked(nativeCommands.writeNativeFile).mockImplementation(async(root,grant)=>{
    expect(approved).toBe(true);expect(root).toBe(folder);expect(grant).toBe('live-audit-grant');approved=false;
    writeFileSync(file,pendingContent,{encoding:'utf8',flag:'wx'});
    return {FullName:file,Length:Buffer.byteLength(pendingContent,'utf8'),Words:pendingContent.trim().split(/\s+/u).length,Verified:readFileSync(file,'utf8')===pendingContent};
  });
  const runtime:ChatToolRuntime={settings:()=>settings,directory:folder,signal,mode:'chat',regenerate:false,searchEnabled:false,fileWordRange:{min:200,max:300},command:async()=>{throw new Error('No shell needed for file IO');},createFile:async(path,content)=>executeApprovedFile({root:folder,path,content,signal,approve,event})};
  let answer='';const evidence:string[]=[];
  try{
    for await(const chunk of streamToolAgent({endpoint,protocol:'ollama',providerId:'ollama',model,signal,simpleTask:true,reasoning:{capability,choice:'auto'},messages:[
      {role:'system',content:'For file creation you MUST use structured API create_file. Generate a complete Russian story of 200–300 whitespace-separated words in its content argument. Aim for 240 words. Do not print the story in the chat. Do not claim creation until a successful tool result. Words in the tool result is the verified count on disk; Length is bytes, NEVER infer words from bytes. Never use textual XML tool tags.'},
      {role:'user',content:`Создай новый TXT-файл ${file} и запиши туда красивую историю о художнике манхвы на 200–300 слов. Используй create_file.`},
    ]},{tools:()=>chatToolDefinitions(runtime).filter(tool=>tool.function.name==='create_file'),execute:(name,args)=>executeChatTool(name,args,runtime),evidence:text=>evidence.push(text)}))if(chunk.type==='content')answer+=chunk.text;
    expect(approve).toHaveBeenCalledTimes(1);expect(nativeCommands.writeNativeFile).toHaveBeenCalledTimes(1);expect(nativeCommands.codeRun).not.toHaveBeenCalled();
    const content=readFileSync(file,'utf8');const wordCount=content.trim().split(/\s+/u).length;
    expect(wordCount).toBeGreaterThanOrEqual(200);expect(wordCount).toBeLessThanOrEqual(300);
    expect(evidence.some(text=>text.startsWith('create_file:')&&text.includes('"ok":true'))).toBe(true);
    const requests=getToolDiagnostics().filter(entry=>entry.event==='provider.request'&&(entry.data as {tools?:{function:{name:string}}[]}).tools?.some(tool=>tool.function.name==='create_file'));
    expect(requests.some(entry=>(entry.data as {thinking:unknown}).thinking===false)).toBe(true);
    mkdirSync('artifacts',{recursive:true});writeFileSync('artifacts/tool-calling-story-live.json',JSON.stringify({passed:true,model,filename,wordCount,content,answer,approvalCount:approve.mock.calls.length,executionCount:vi.mocked(nativeCommands.writeNativeFile).mock.calls.length,evidence,diagnostics:getToolDiagnostics(),bridge:'Real Ollama + production dispatcher/approved executor + real literal filesystem write; Rust IPC bridge mocked, Rust authorization tested separately'},null,2));
  }finally{if(existsSync(file))unlinkSync(file);rmdirSync(folder);}
},190000);
