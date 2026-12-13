// @vitest-environment jsdom
import {render,screen,cleanup,waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach,expect,it,vi} from 'vitest';
import {ConnectionsEditor} from './ConnectionsEditor';
import {DEFAULT_SETTINGS} from '../core/types';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it('does not carry a previous connection adapter into a new or local connection',async()=>{
 const user=userEvent.setup(),onUpdate=vi.fn();
 render(<ConnectionsEditor settings={{...DEFAULT_SETTINGS,customProviders:[{id:'custom-polza',name:'Cloud',endpoint:'https://example.com/v1/chat/completions',protocol:'openai',adapter:'polza',requiresKey:true,isLocal:false,defaultModel:'same',models:['same']}]}} onUpdate={onUpdate}/>);
 await user.click(screen.getByRole('button',{name:'Изменить Cloud'}));
 expect(screen.getByLabelText('Адаптер параметров мышления')).toHaveProperty('value','polza');
 await user.click(screen.getByRole('button',{name:'Локальная модель'}));
 expect(screen.getByLabelText('Протокол')).toHaveProperty('value','ollama');
 expect(screen.getByLabelText('Адаптер параметров мышления')).toHaveProperty('value','compatible');
 await user.type(screen.getByLabelText('Название'),'Local');await user.type(screen.getByLabelText('Начальная модель'),'same');
 await user.click(screen.getByRole('button',{name:'Добавить подключение'}));
 const local=onUpdate.mock.calls[0][0].customProviders.at(-1);expect(local.id).not.toBe('custom-polza');expect(local.protocol).toBe('ollama');expect(local.adapter).not.toBe('polza');
 expect(screen.getByLabelText('Протокол')).toHaveProperty('value','openai');
 expect(screen.getByLabelText('Адаптер параметров мышления')).toHaveProperty('value','compatible');
});

it('discovers and saves a llama.cpp model using its opaque ID and the existing catalog',async()=>{
 const user=userEvent.setup(),onUpdate=vi.fn();
 const fetcher=vi.fn(async()=>Response.json({data:[{id:'one'},{id:'Namespace/Second:Q4_K'}]}));
 vi.stubGlobal('fetch',fetcher);
 render(<ConnectionsEditor settings={DEFAULT_SETTINGS} onUpdate={onUpdate}/>);
 await user.click(screen.getByRole('button',{name:'Подключить llama.cpp'}));
 const address=screen.getByLabelText('Адрес llama-server');
 await user.clear(address);
 await user.type(address,'http://127.0.0.1:8082/prefix/v1/');
 await user.click(screen.getByRole('button',{name:'Найти модели'}));
 await user.selectOptions(await screen.findByLabelText('Модели сервера'),'Namespace/Second:Q4_K');
 await user.click(screen.getByRole('button',{name:'Добавить подключение'}));
 expect(fetcher).toHaveBeenCalledOnce();
 expect(fetcher).toHaveBeenCalledWith('http://127.0.0.1:8082/prefix/v1/models',expect.objectContaining({redirect:'error'}));
 expect(onUpdate.mock.calls[0][0].customProviders[0]).toMatchObject({
  endpoint:'http://127.0.0.1:8082/prefix/v1/chat/completions',modelsEndpoint:'http://127.0.0.1:8082/prefix/v1/models',
  adapter:'llamacpp',protocol:'openai',isLocal:true,requiresKey:false,defaultModel:'Namespace/Second:Q4_K',
 });
});

it('does not probe or save a nonlocal address as a local llama.cpp connection',async()=>{
 const user=userEvent.setup(),onUpdate=vi.fn(),fetcher=vi.fn();
 vi.stubGlobal('fetch',fetcher);
 render(<ConnectionsEditor settings={DEFAULT_SETTINGS} onUpdate={onUpdate}/>);
 await user.click(screen.getByRole('button',{name:'Подключить llama.cpp'}));
 const address=screen.getByLabelText('Адрес llama-server');
 await user.clear(address);
 await user.type(address,'https://remote.example/v1');
 await user.click(screen.getByRole('button',{name:'Найти модели'}));
 expect((await screen.findByRole('alert')).textContent).toContain('локальный HTTP(S) адрес');
 await user.type(screen.getByLabelText('Начальная модель'),'manual');
 await user.click(screen.getByRole('button',{name:'Добавить подключение'}));
 await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('локальный HTTP(S) адрес'));
 expect(fetcher).not.toHaveBeenCalled();
 expect(onUpdate).not.toHaveBeenCalled();
});
