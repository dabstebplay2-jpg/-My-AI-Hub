import {expect,it} from 'vitest';
import {ContextCapacityError,estimateRequestTokens,fitRequestContext,requiredUserContext} from './generation-policy';
import type {ChatMessage} from './providers/openai-compatible';
const picture:ChatMessage={role:'user',content:[{type:'text',text:'Прикреплённое изображение'},{type:'image_url',image_url:{url:'data:image/png;base64,AA=='}}]};
const question='Опиши вложенное изображение и сравни с локальным файлом.';
it('preserves the needed historical image across compaction and a completed tool round',()=>{
  const system:ChatMessage={role:'system',content:'Соблюдай разрешения.'};
  const last:ChatMessage={role:'user',content:question};
  const history:ChatMessage[]=[system,picture,{role:'assistant',content:'Длинное обсуждение. '.repeat(5000)},last,{role:'assistant',content:'',tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:'{"path":"a.txt"}'}}]},{role:'tool',tool_name:'read_file',tool_call_id:'read',content:'{"ok":true,"result":"Проверенные данные файла"}'}];
  const snapshot=JSON.stringify(history);const packed=fitRequestContext(history,[],6500,question,8192);
  expect(packed.compacted).toBe(true);expect(packed.messages.some(m=>m.content===picture.content)).toBe(true);expect(packed.messages).toContain(last);
  expect(packed.messages.some(m=>m.tool_call_id==='read')).toBe(true);expect(estimateRequestTokens(packed.messages)).toBeLessThanOrEqual(6500);expect(JSON.stringify(history)).toBe(snapshot);
});
it('rejects insufficient visual context explicitly instead of sending a text-only substitute',()=>{
  expect(()=>fitRequestContext([picture,{role:'user',content:question}],[],3000,question,4096)).toThrow(ContextCapacityError);
  expect(requiredUserContext([picture,{role:'user',content:'Привет'}],'Привет')).toHaveLength(1);
});
