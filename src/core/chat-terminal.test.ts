import {beforeEach,it,expect,vi} from 'vitest';
import {runChatTerminalTask} from './chat-terminal';
import {nextCommand} from './coding';
import * as native from './coding-native';
vi.mock('./coding',()=>({nextCommand:vi.fn()}));
vi.mock('./coding-native',()=>({codePrepareCommand:vi.fn(),codeApproveCommand:vi.fn(),codeRun:vi.fn(),codeCancel:vi.fn()}));
const proposal={done:false,message:'Create file',command:'Create file; Get-Item file',scope:'host' as const,shell:'powershell' as const};
const ticket={id:'grant',root:'C:/fixture',command:proposal.command,scope:'host' as const,shell:'powershell' as const,timeout:60,needsApproval:true,approved:false};
const setup=()=>({task:'Создай файл на рабочем столе с названием тест.html и сделай маленький сайтик',environment:{root:'C:/fixture',desktop:'C:/Users/Fixture/Desktop',downloads:'C:/Users/Fixture/Downloads'},context:'',model:{endpoint:'https://fixture.test',model:'fixture'},signal:new AbortController().signal,approve:vi.fn(async()=>true),event:vi.fn(),output:vi.fn()});
beforeEach(()=>{vi.resetAllMocks();vi.mocked(nextCommand).mockResolvedValueOnce(proposal).mockResolvedValue({done:true,message:'Готово'});vi.mocked(native.codePrepareCommand).mockResolvedValue(ticket);vi.mocked(native.codeApproveCommand).mockResolvedValue();vi.mocked(native.codeCancel).mockResolvedValue();vi.mocked(native.codeRun).mockResolvedValue({code:0,status:'completed',stdout:'C:/Users/Fixture/Desktop/тест.html 123 bytes',stderr:'',truncated:false,elapsedMs:12});});
it('waits for approval and feeds only actual native output to the model',async()=>{
 const options=setup();let decide!:(value:boolean)=>void;options.approve.mockImplementation(()=>new Promise(resolve=>{decide=resolve;}));const running=runChatTerminalTask(options);
 await vi.waitFor(()=>expect(options.approve).toHaveBeenCalledWith(ticket));expect(native.codeRun).not.toHaveBeenCalled();decide(true);const result=await running;
 expect(native.codeApproveCommand).toHaveBeenCalledWith('grant',true);expect(native.codeRun).toHaveBeenCalledWith(ticket.root,expect.any(String),ticket.command,60,expect.any(Function),'grant');expect(vi.mocked(nextCommand).mock.calls[1][3]).toContain('123 bytes');expect(result.text).toContain('Фактически выполнено команд: 1');expect(vi.mocked(nextCommand).mock.calls[0][2]).toContain('C:/Users/Fixture/Desktop');
});
it('does not execute a rejected command',async()=>{const options=setup();options.approve.mockResolvedValue(false);expect((await runChatTerminalTask(options)).status).toBe('declined');expect(native.codeRun).not.toHaveBeenCalled();expect(native.codeApproveCommand).toHaveBeenCalledWith('grant',false);});
it('uses native automatic sandbox grants without displaying an unnecessary approval',async()=>{const options=setup();vi.mocked(native.codePrepareCommand).mockResolvedValue({...ticket,scope:'sandbox',needsApproval:false,approved:true});await runChatTerminalTask(options);expect(options.approve).not.toHaveBeenCalled();expect(native.codeRun).toHaveBeenCalledTimes(1);});
it('revokes a ticket when stopped while waiting for approval',async()=>{const options=setup(),controller=new AbortController();options.signal=controller.signal;options.approve.mockImplementation(async()=>{controller.abort();return true;});await expect(runChatTerminalTask(options)).rejects.toThrow();expect(native.codeRun).not.toHaveBeenCalled();expect(native.codeApproveCommand).toHaveBeenCalledWith('grant',false);});
it('cancels the active native process when the chat is stopped',async()=>{const options=setup(),controller=new AbortController();options.signal=controller.signal;vi.mocked(native.codeRun).mockImplementation(async()=>{controller.abort();return {code:null,status:'cancelled',stdout:'',stderr:'',elapsedMs:1,truncated:false};});await expect(runChatTerminalTask(options)).rejects.toThrow();expect(native.codeCancel).toHaveBeenCalled();});
it('bounds the loop and never treats a model-only answer as execution',async()=>{vi.mocked(nextCommand).mockReset().mockResolvedValue({done:true,message:'Файл создан'});const options=setup();expect((await runChatTerminalTask(options)).text).toContain('Команды не выполнялись');expect(native.codeRun).not.toHaveBeenCalled();});
it('retains evidence of command failure instead of claiming success',async()=>{vi.mocked(native.codeRun).mockResolvedValue({code:1,status:'completed',stdout:'',stderr:'Access denied',elapsedMs:1,truncated:false});expect((await runChatTerminalTask(setup())).text).toContain('Access denied');expect(vi.mocked(nextCommand).mock.calls[1][3]).toContain('код: 1');});
it('does not run anything when the command planner fails',async()=>{vi.mocked(nextCommand).mockReset().mockRejectedValue(new Error('Invalid JSON'));await expect(runChatTerminalTask(setup())).rejects.toThrow('Выполнено команд: 0');expect(native.codePrepareCommand).not.toHaveBeenCalled();});

it('stops at five commands and preserves output for every completed command',async()=>{vi.mocked(nextCommand).mockReset().mockResolvedValue(proposal);const result=await runChatTerminalTask(setup());expect(result.status).toBe('limit');expect(result.executed).toBe(5);expect(native.codeRun).toHaveBeenCalledTimes(5);});

it('repairs a malformed planner response once without treating it as executable output',async()=>{
 vi.mocked(nextCommand).mockReset().mockRejectedValueOnce(new SyntaxError('Unexpected DSML')).mockResolvedValueOnce(proposal).mockResolvedValue({done:true,message:'Done'});
 const options=setup();await runChatTerminalTask(options);expect(native.codeRun).toHaveBeenCalledTimes(1);expect(nextCommand).toHaveBeenCalledTimes(3);expect(options.approve).toHaveBeenCalledTimes(1);
});
