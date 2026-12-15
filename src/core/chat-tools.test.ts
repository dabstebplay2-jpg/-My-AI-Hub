import {beforeEach,expect,it,vi} from 'vitest';
import {chatToolDefinitions,executeChatTool,preparePythonTools,type ChatToolRuntime} from './chat-tools';
import {invoke} from '@tauri-apps/api/core';
import {DEFAULT_SETTINGS} from './types';
import {executeTool} from './tools';
import {resolveFilePath} from './native';
import {mkdtempSync,writeFileSync,readFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
vi.mock('./tools',()=>({executeTool:vi.fn()}));
vi.mock('./native',()=>({resolveFilePath:vi.fn()}));
vi.mock('@tauri-apps/api/core',()=>({invoke:vi.fn()}));
function setup():ChatToolRuntime {
  const settings=structuredClone(DEFAULT_SETTINGS);
  return {settings:()=>settings,directory:'Z:\\test',signal:new AbortController().signal,mode:'chat',regenerate:false,searchEnabled:true,command:vi.fn(async()=>({ok:true,text:'native output'})),createFile:vi.fn(async()=>({ok:true,text:'native file receipt'}))};
}
beforeEach(()=>{vi.resetAllMocks();vi.mocked(resolveFilePath).mockResolvedValue('Z:\\test\\literal.txt');});
it.each(['plan','regenerate','terminal disabled','file creation disabled'])('does not offer or execute mutations when %s',async mode=>{
  const runtime=setup();
  if(mode==='plan')runtime.mode='plan';
  if(mode==='regenerate')runtime.regenerate=true;
  if(mode==='terminal disabled')runtime.settings().terminalEnabled=false;
  if(mode==='file creation disabled')runtime.settings().enabledTools.create_file=false;
  expect(chatToolDefinitions(runtime).map(tool=>tool.function.name)).not.toContain('run_command');
  expect(chatToolDefinitions(runtime).map(tool=>tool.function.name)).not.toContain('create_file');
  await expect(executeChatTool('run_command',{command:'Get-Location',shell:'powershell',scope:'host'},runtime)).rejects.toThrow('запрещён');
  expect(runtime.command).not.toHaveBeenCalled();expect(executeTool).not.toHaveBeenCalled();
});
it('passes exact structured command, shell and scope to the native authorization path',async()=>{
  const runtime=setup();await executeChatTool('run_command',{command:'Get-Location',shell:'powershell',scope:'sandbox'},runtime);
  expect(runtime.command).toHaveBeenCalledWith('Get-Location','powershell','sandbox');expect(executeTool).not.toHaveBeenCalled();
});
it('validates and dispatches Python separately from the shell',async()=>{
  const runtime=setup();
  runtime.groups=new Set(['files','discovery']);
  runtime.python=vi.fn(async()=>({ok:true,text:'42'}));
  vi.mocked(invoke).mockResolvedValue(['standard','data']);
  await preparePythonTools(runtime);
  expect(chatToolDefinitions(runtime).map(tool=>tool.function.name)).toContain('run_python');
  await expect(executeChatTool('run_python',{code:'print(42)',timeout:100},runtime)).rejects.toThrow();
  await expect(executeChatTool('run_python',{code:'print(42)',environment:'data'},runtime)).resolves.toEqual({ok:true,text:'42'});
  expect(runtime.python).toHaveBeenCalledExactlyOnceWith({code:'print(42)',inputs:[],outputs:[],timeout:45,environment:'data'});
  expect(runtime.command).not.toHaveBeenCalled();
});
it('advertises only the installed image on file discovery and rejects missing data before approval',async()=>{
  const runtime=setup();
  runtime.groups=new Set(['discovery']);
  runtime.python=vi.fn();
  vi.mocked(invoke).mockResolvedValue(['standard']);
  await preparePythonTools(runtime);
  expect(invoke).not.toHaveBeenCalled();
  const discovered=await executeChatTool('discover_tools',{group:'files'},runtime);
  expect(invoke).toHaveBeenCalledExactlyOnceWith('code_python_environments');
  expect(discovered.text).toContain('run_python');
  expect(discovered.text).not.toContain('openpyxl');
  const tool=chatToolDefinitions(runtime).find(tool=>tool.function.name==='run_python');
  expect(tool?.function.parameters).toMatchObject({properties:{environment:{enum:['standard']}}});
  await expect(executeChatTool('run_python',{code:'print(42)',environment:'data'},runtime)).rejects.toThrow('dd-execution:3');
  expect(runtime.python).not.toHaveBeenCalled();
});
it('does not advertise Python when Docker is unavailable',async()=>{
  const runtime=setup();
  runtime.python=vi.fn();
  vi.mocked(invoke).mockRejectedValue(new Error('offline'));
  await preparePythonTools(runtime);
  expect(chatToolDefinitions(runtime).map(tool=>tool.function.name)).not.toContain('run_python');
  await expect(executeChatTool('run_python',{code:'print(42)'},runtime)).rejects.toThrow('Docker Desktop');
  expect(runtime.python).not.toHaveBeenCalled();
});
it('can use an installed data image without a separate standard tag',async()=>{
  const runtime=setup();
  runtime.python=vi.fn(async()=>({ok:true,text:'42'}));
  vi.mocked(invoke).mockResolvedValue(['data']);
  await preparePythonTools(runtime);
  await executeChatTool('run_python',{code:'print(42)'},runtime);
  expect(runtime.python).toHaveBeenCalledWith(expect.objectContaining({environment:'data'}));
});
it('reads the persisted UTF-8 output without starting a second Docker job',async()=>{
  const runtime=setup();
  runtime.python=vi.fn();
  runtime.pythonOutputs=()=>[{name:'total.json',base64:btoa('{"total":42}')}];
  const result=await executeChatTool('read_python_artifact',{name:'total.json'},runtime);
  expect(result).toEqual({ok:true,text:'{"total":42}'});
  expect(runtime.python).not.toHaveBeenCalled();
});
it.each([{path:5},{path:'a',extra:'untrusted'},{},{path:'bad\0path'}])('rejects invalid file arguments before dispatch: %j',async args=>{
  const runtime=setup();await expect(executeChatTool('list_files',args,runtime)).rejects.toThrow();expect(executeTool).not.toHaveBeenCalled();
});
it('never sends create_file to the direct-write tool and treats file contents as literal data',async()=>{
  const runtime=setup();const content="'; Remove-Item X; $(whoami)\nПривет";
  await executeChatTool('create_file',{path:'literal.txt',content},runtime);
  expect(executeTool).not.toHaveBeenCalled();expect(runtime.command).not.toHaveBeenCalled();
  expect(runtime.createFile).toHaveBeenCalledWith('Z:\\test\\literal.txt',content);
});
it('rechecks disabled tools at execution time',async()=>{
  const runtime=setup();expect(chatToolDefinitions(runtime).some(tool=>tool.function.name==='list_files')).toBe(true);
  runtime.settings().enabledTools.list_files=false;
  await expect(executeChatTool('list_files',{path:'Z:\\test'},runtime)).rejects.toThrow('выключен');expect(executeTool).not.toHaveBeenCalled();
});
it('validates a requested word range before approving or writing a file',async()=>{
  const runtime=setup();runtime.fileWordRange={min:200,max:300};
  const short=await executeChatTool('create_file',{path:'story.txt',content:'Too short'},runtime);expect(short.ok).toBe(false);expect(short.text).toContain('НЕ создавался');expect(runtime.command).not.toHaveBeenCalled();
  await executeChatTool('create_file',{path:'story.txt',content:Array(240).fill('слово').join(' ')},runtime);expect(runtime.createFile).toHaveBeenCalledTimes(1);
});
it('dispatches >20 KB literal UTF-8 content, reads it back and never uses a shell',async()=>{
  const directory=mkdtempSync(path.join(tmpdir(),'dabsteb-create-'));
  const file=path.join(directory,'literal.txt');const runtime=setup();
  vi.mocked(resolveFilePath).mockResolvedValue(file);
  runtime.createFile=async(file,content)=>{try{writeFileSync(file,content,{encoding:'utf8',flag:'wx'});return {ok:true,text:JSON.stringify({Verified:readFileSync(file,'utf8')===content,Words:content.trim().split(/\s+/).length})};}catch(error){return {ok:false,text:String(error)};}};
  const content='<html><body>Привет ₽ \' \" $() ` &</body></html>\n'.repeat(2000);
  try{
    const result=await executeChatTool('create_file',{path:file,content},runtime);
    expect(result.ok).toBe(true);expect(result.text).toContain('"Verified":true');expect(readFileSync(file,'utf8')).toBe(content);expect(runtime.command).not.toHaveBeenCalled();
    const duplicate=await executeChatTool('create_file',{path:file,content:'Overwritten'},runtime);
    expect(duplicate.ok).toBe(false);expect(readFileSync(file,'utf8')).toBe(content);
  }finally{unlinkSync(file);rmdirSync(directory);}
});
