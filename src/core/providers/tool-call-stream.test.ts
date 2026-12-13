import {expect,it} from 'vitest';
import {ToolCallStream} from './tool-call-stream';
it.each([undefined,'stable-call'])('does not dispatch duplicate full Ollama snapshots with ID %s',id=>{
  const calls=new ToolCallStream();const snapshot=[{...(id?{id}:{}),function:{name:'create_file',arguments:{path:'test.html',content:'Привет'.repeat(20000)}}}];
  calls.add(snapshot,true);calls.add(snapshot,true);expect(calls.finish(true)).toHaveLength(1);
});
it('supports >20 KB structured file contents without shell encoding',()=>{
  const calls=new ToolCallStream();const content='<html>Привет ₽</html>'.repeat(10000);calls.add([{index:0,id:'file',function:{name:'create_file',arguments:JSON.stringify({path:'test.html',content})}}]);expect(JSON.parse(calls.finish(true)[0].function.arguments).content).toBe(content);
});
