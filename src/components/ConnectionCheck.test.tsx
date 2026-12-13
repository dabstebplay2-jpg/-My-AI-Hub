// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {ConnectionCheck} from './ConnectionCheck';
import {DEFAULT_SETTINGS} from '../core/types';
import {request} from '../core/native';
vi.mock('../core/native',()=>({request:vi.fn()}));
beforeEach(()=>vi.resetAllMocks());afterEach(cleanup);
it('diagnoses Ollama Origin rejection without modifying server settings',async()=>{
  vi.mocked(request).mockResolvedValue(new Response('Forbidden',{status:403}));
  render(<ConnectionCheck settings={structuredClone(DEFAULT_SETTINGS)}/>);
  await userEvent.setup().click(screen.getByRole('button',{name:'Проверить подключение'}));
  expect((await screen.findByRole('status')).textContent).toContain('OLLAMA_ORIGINS');
  expect(screen.getByRole('status').textContent).toContain('автоматически не меняются');expect(request).toHaveBeenCalledTimes(1);
});
it('checks actual returned model count and cleans up an unfinished connection on unmount',async()=>{
  vi.mocked(request).mockResolvedValueOnce(Response.json({models:[{name:'qwen'}]}));
  const view=render(<ConnectionCheck settings={structuredClone(DEFAULT_SETTINGS)}/>);
  await userEvent.setup().click(screen.getByRole('button',{name:'Проверить подключение'}));
  expect((await screen.findByRole('status')).textContent).toContain('Моделей в ответе: 1');
  vi.mocked(request).mockImplementationOnce(async()=>new Promise(()=>{}));
  await userEvent.setup().click(screen.getByRole('button',{name:'Проверить подключение'}));
  const signal=vi.mocked(request).mock.calls.at(-1)![1]!.signal!;expect(signal.aborted).toBe(false);view.unmount();expect(signal.aborted).toBe(true);
});
