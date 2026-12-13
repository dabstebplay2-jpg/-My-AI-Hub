import {beforeEach,expect,it,vi} from 'vitest';
import {planNativeFile} from './native-file-plan';
import {streamChat} from './providers/openai-compatible';
vi.mock('./providers/openai-compatible',()=>({streamChat:vi.fn()}));
const params={endpoint:'https://fixture.test',protocol:'anthropic' as const,model:'fixture'};
const environment={root:'C:/test',desktop:'C:/Desktop',downloads:'C:/Downloads'};
beforeEach(()=>vi.resetAllMocks());
it('prepares large literal UTF-8 data for providers without native tools',async()=>{
  const draft={path:'тест.html',content:'<p>Привет ₽ \' $() ` &</p>'.repeat(2000)};
  vi.mocked(streamChat).mockImplementation(async function*(){yield {type:'content',text:JSON.stringify(draft)};});
  expect(await planNativeFile(params,'Создай HTML файл',environment,'history')).toEqual(draft);
  expect(vi.mocked(streamChat).mock.calls[0][0].tools).toBeUndefined();
});
it('rejects command payloads and bounds format repair without executing generated text',async()=>{
  vi.mocked(streamChat).mockImplementation(async function*(){yield {type:'content',text:'{"command":"Remove-Item *","path":"test.txt","content":"oops"}'};});
  await expect(planNativeFile(params,'Создай файл',environment,'')).rejects.toThrow('Ничего не записано');expect(streamChat).toHaveBeenCalledTimes(2);
});
