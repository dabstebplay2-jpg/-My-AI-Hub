// @vitest-environment jsdom
import {useState} from 'react';
import {cleanup,render,screen,waitFor,fireEvent} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {ConnectionsEditor} from './ConnectionsEditor';
import {MediaStudio} from './MediaStudio';
import {ReasoningSelector} from './ReasoningSelector';
import {DEFAULT_SETTINGS} from '../core/types';
import {request} from '../core/native';
import {getProvider} from '../config/providers';
import {documentedCapability} from '../core/reasoning';
vi.mock('../core/native',async original=>({...await original<object>(),request:vi.fn()}));
beforeEach(()=>{vi.resetAllMocks();localStorage.clear();});afterEach(cleanup);
it('adds and edits a local model connection without changing its ID or losing the key',async()=>{
 let latest=DEFAULT_SETTINGS;function Harness(){const [settings,setSettings]=useState(DEFAULT_SETTINGS);latest=settings;return <ConnectionsEditor settings={settings} onUpdate={v=>setSettings(p=>({...p,...v}))}/>;}
 render(<Harness/>);const user=userEvent.setup();await user.type(screen.getByLabelText('Название'),'Local test');await user.type(screen.getByLabelText('Endpoint'),'http://localhost:1234/v1/chat/completions');await user.click(screen.getByLabelText('Локальный сервер'));await user.type(screen.getByLabelText('Начальная модель'),'test-model');await user.type(screen.getByLabelText(/API-ключ \(для/),'fixture-secret');await user.click(screen.getByRole('button',{name:'Добавить подключение'}));
 const id=latest.customProviders![0].id;expect(latest.customProviders![0]).toMatchObject({isLocal:true,requiresKey:false});expect(latest.apiKeys[id]).toBe('fixture-secret');
 await user.click(screen.getByRole('button',{name:'Изменить Local test'}));const name=screen.getByLabelText('Название');await user.clear(name);await user.type(name,'Edited local');await user.click(screen.getByRole('button',{name:'Сохранить подключение'}));expect(latest.customProviders).toHaveLength(1);expect(latest.customProviders![0]).toMatchObject({id,name:'Edited local'});expect(latest.apiKeys[id]).toBe('fixture-secret');
});
it('polls a media job without resubmitting generation and restores its saved ID',async()=>{
 vi.mocked(request).mockResolvedValueOnce(new Response('{"id":"job-test","status":"pending"}')).mockResolvedValueOnce(new Response('{"id":"job-test","status":"completed","data":{"url":"https://cdn.example/video.mp4"}}'));
 const origin={chatId:"one",projectId:"first"};const onResult=vi.fn();const view=render(<MediaStudio target={origin} kind="video" keys={{polza:'fixture'}} onClose={vi.fn()} onResult={onResult}/>);const user=userEvent.setup();await user.type(screen.getByLabelText('Описание'),'Test landscape');await user.click(screen.getByRole('button',{name:'Создать'}));await screen.findByText('Задача: job-test');
 view.unmount();render(<MediaStudio target={{chatId:"other",projectId:"other"}} kind="video" keys={{polza:'fixture'}} onClose={vi.fn()} onResult={onResult}/>);expect(screen.getByText('Задача: job-test')).toBeTruthy();await user.click(screen.getByRole('button',{name:'Проверить статус'}));await waitFor(()=>expect(onResult).toHaveBeenCalledTimes(1));
 expect(vi.mocked(request).mock.calls.map(call=>call[1]?.method)).toEqual(['POST','GET']);expect(onResult.mock.calls[0][1]).toEqual(origin);expect(onResult.mock.calls[0][0].urls).toEqual(['https://cdn.example/video.mp4']);
});
it('maps slider positions to exact supported effort values only',()=>{
 const cap=documentedCapability(getProvider('openai'),'gpt-6.1-sol');const onChange=vi.fn();render(<ReasoningSelector state={{key:"fixture",cap,loading:false,error:'',config:{capability:cap,choice:'auto',budget:4096},refresh:vi.fn()}} onChange={onChange}/>);
 fireEvent.change(screen.getByLabelText('Уровень мышления'),{target:{value:5}});expect(onChange).toHaveBeenCalledWith('max',4096);expect(screen.queryByRole('option',{name:/Insta/})).toBeNull();
});
