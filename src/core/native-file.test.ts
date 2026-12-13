import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {executeApprovedFile} from './approved-command';
import * as native from './coding-native';
vi.mock('./coding-native',()=>({prepareNativeFile:vi.fn(),writeNativeFile:vi.fn(),codeApproveCommand:vi.fn()}));
beforeEach(()=>{vi.resetAllMocks();vi.mocked(native.codeApproveCommand).mockResolvedValue();vi.mocked(native.prepareNativeFile).mockResolvedValue({id:'grant',root:'C:/test',command:'New file',operation:'create_file',scope:'host',shell:'powershell',timeout:60,needsApproval:true,approved:false});vi.mocked(native.writeNativeFile).mockResolvedValue({FullName:'C:/test/a.html',Length:25000,Words:3000,Verified:true});});
const options=()=>({root:'C:/test',path:'C:/test/a.html',content:'Привет <>& $()'.repeat(2500),signal:new AbortController().signal,approve:vi.fn(async()=>true),event:vi.fn()});
it('waits for approval before literal file IO and returns a verified receipt',async()=>{
  const request=options();const result=await executeApprovedFile(request);expect(result.ok).toBe(true);expect(native.prepareNativeFile).toHaveBeenCalledWith(request.root,request.path,request.content);expect(native.codeApproveCommand).toHaveBeenCalledWith('grant',true);expect(native.writeNativeFile).toHaveBeenCalledWith('C:/test','grant');
  expect(vi.mocked(native.codeApproveCommand).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(native.writeNativeFile).mock.invocationCallOrder[0]);
});
it('revokes a refused ticket without writing and halts the agent',async()=>{
  const result=await executeApprovedFile({...options(),approve:async()=>false});expect(result.halt).toBe(true);expect(native.codeApproveCommand).toHaveBeenCalledWith('grant',false);expect(native.writeNativeFile).not.toHaveBeenCalled();
});
it('cancels approval and does not fall back to a shell or unapproved write',async()=>{
  const controller=new AbortController();await expect(executeApprovedFile({...options(),signal:controller.signal,approve:async()=>{controller.abort();return true;}})).rejects.toThrow();expect(native.writeNativeFile).not.toHaveBeenCalled();expect(native.codeApproveCommand).toHaveBeenCalledWith('grant',false);
});
