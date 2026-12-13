import {expect,it,vi} from 'vitest';
import {nextCommand,parseCommandDecision} from './coding';
import {streamChat} from './providers/openai-compatible';
vi.mock('./providers/openai-compatible',()=>({streamChat:vi.fn()}));
it('parses commands as proposals with an explicit shell and scope',()=>{
 expect(parseCommandDecision('{"done":false,"message":"Inspect","command":"Get-Location","shell":"powershell","scope":"host"}').scope).toBe('host');
 expect(()=>parseCommandDecision('{"done":false,"message":"x","command":"echo x","shell":"cmd","scope":"sandbox"}')).toThrow();
 expect(()=>parseCommandDecision('{"done":false,"message":"x","command":"x","shell":"bash","scope":"host"}')).toThrow();
 expect(parseCommandDecision('{"done":true,"message":"Done","command":"not executed"}')).toEqual({done:true,message:'Done'});
});
it('passes actual previous results to the next decision without exposing native permissions as a tool',async()=>{
 vi.mocked(streamChat).mockImplementation(async function*(){yield {type:'content',text:'{"done":true,"message":"Finished"}'};});
 expect((await nextCommand({endpoint:'https://example.test',model:'test'},'Goal','Context','exit code 7')).done).toBe(true);
 const params=vi.mocked(streamChat).mock.calls[0][0]; expect(JSON.stringify(params.messages)).toContain('exit code 7'); expect(params).not.toHaveProperty('tools');
});
