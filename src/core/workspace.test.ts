import { describe, expect, it } from 'vitest';
import { EMPTY_STATE, exportChat, exportWorkspace, forkChat, importWorkspace, newChat, newProject, parseWorkspace, projectContext, searchChats } from './workspace';
import type { AppState } from './types';
import {modelRef} from './model-catalog';

function fixture(): AppState {
  const project = { ...newProject(), name: 'Разработка', instructions: 'Используй TypeScript', documents: [{ id: 'doc', name: 'brief.txt', text: 'Цель: локальное приложение' }] };
  const chat = { ...newChat(project.id), title: 'Настройки', messages: [{ role: 'user' as const, content: 'Где лежит единорог?' }, { role: 'assistant' as const, content: 'В папке проекта.' }] };
  chat.attachments[0] = [{ id: 'attachment_notes', name: 'notes.txt', type: 'text/plain', text: 'evidence' }];
  chat.sources[1] = [{ title: 'Docs', url: 'https://example.com/docs', snippet: 'source evidence' }];
  chat.toolContexts[1] = 'tool evidence'; chat.reasonings[1] = 'reasoning';
  chat.generationModels[1] = { provider: 'Test', model: 'test-model' };
  return { ...EMPTY_STATE, projects: { [project.id]: project }, chats: { [chat.id]: chat }, activeChatId: chat.id, activeProjectId: project.id };
}

describe('workspace migration and portability', () => {
  it('preserves canonical provider identity, exact model IDs and saved preferences across repeated restoration',()=>{
    const state=parseWorkspace({providerId:'polza',model:'anthropic/Claude:Q4',chats:{one:{messages:[],pinned:true,modelSelection:{providerId:'polza',modelId:'anthropic/Claude:Q4'}},two:{messages:[],generationModels:{1:{provider:'Anthropic',providerId:'polza',model:'anthropic/Claude:Q4'}}}}});
    expect(state.chats.one.modelSelection).toEqual(modelRef('polza','anthropic/Claude:Q4'));expect(state.chats.one.pinned).toBe(true);
    expect(state.chats.two.modelSelection?.providerId).toBe('polza');expect(parseWorkspace(JSON.parse(JSON.stringify(state)))).toEqual(state);
  });
  it('defaults only an absent legacy connection without rerouting an explicit unknown connection', () => {
    const absent=parseWorkspace({chats:{}}),unknown=parseWorkspace({chats:{},providerId:'unavailable-connection',model:'same'});
    expect(absent.providerId).toBe(EMPTY_STATE.providerId);expect(absent.model).toBe(EMPTY_STATE.model);
    expect(unknown.providerId).toBe('unavailable-connection');expect(unknown.model).toBe('same');
  });
  it('opens the old v20 history with compatible defaults', () => {
    const state = parseWorkspace({ providerId: 'polza', model: 'custom', chats: { old: { title: 'Старый чат', messages: [{ role: 'user', content: 'Привет' }] } }, activeChatId: 'old' });
    expect(state.chats.old.projectId).toBeNull(); expect(state.chats.old.archived).toBe(false);
    expect(state.chats.old.style).toBe('balanced'); expect(state.chats.old.sources).toEqual({});
    expect(state.chats.old.artifactEdits).toEqual({}); expect(state.activeChatId).toBe('old');
  });
  it('preserves known fields while rejecting malformed arrays and executable source URLs', () => {
    const state = parseWorkspace({ chats: { c: { messages: [{ role: 'assistant', content: 'Hi' }], reasonings: { 0: {} }, attachments: { 0: {} }, sources: { 0: [{ url: 'javascript:alert(1)' }] }, steps: { 0: null } } } });
    expect(state.chats.c.reasonings).toEqual({}); expect(state.chats.c.attachments[0]).toEqual([]);
    expect(state.chats.c.sources[0]).toEqual([]); expect(state.chats.c.steps[0]).toEqual([]);
    expect(() => parseWorkspace([])).toThrow();
  });
  it('exports a complete workspace without provider credentials and merges imports without overwriting IDs', () => {
    const original = fixture();
    const chat = Object.values(original.chats)[0];
    const json = exportWorkspace({ ...original, apiKeys: { openai: 'secret-token' } } as typeof original);
    expect(json).not.toContain('secret-token'); expect(json).not.toContain('apiKeys');
    const merged = importWorkspace(json, original);
    expect(Object.values(merged.chats)).toHaveLength(2); expect(Object.values(merged.projects)).toHaveLength(2);
    expect(merged.chats[chat.id]).toBe(chat);
    const imported = Object.values(merged.chats).find(value => value.id !== chat.id)!;
    expect(imported.attachments).toEqual(chat.attachments); expect(imported.sources).toEqual(chat.sources);
    expect(imported.projectId).not.toBe(chat.projectId); expect(merged.projects[imported.projectId!].name).toBe('Разработка');
  });
  it('remaps branch parent links within an imported workspace', () => {
    const original = fixture(); const chat = Object.values(original.chats)[0];
    const branch = forkChat(chat, 1); original.chats[branch.id] = branch;
    const imported = importWorkspace(exportWorkspace(original), { ...EMPTY_STATE, chats: {}, projects: {} });
    const importedBranch = Object.values(imported.chats).find(value => value.parent)!;
    expect(importedBranch.parent!.chatId).not.toBe(chat.id);
    expect(imported.chats[importedBranch.parent!.chatId].title).toBe(chat.title);
  });
  it('rejects unknown or unsupported backup formats before changing state', () => {
    const state = fixture(); const before = JSON.stringify(state);
    for (const json of ['invalid', '{}', '{"format":"ai-hub-workspace","version":2}', '{"format":"ai-hub-workspace","version":1,"workspace":{}}']) expect(() => importWorkspace(json, state)).toThrow();
    expect(JSON.stringify(state)).toBe(before);
  });
  it('imports only completed legacy DD text turns and skips an already imported chat after reloading', () => {
    const current=fixture();
    const source={id:'legacy',title:'Старый DD',archived:true,apiKey:'private-key',messages:[
      {role:'system',content:'Old system instructions'},
      {role:'user',content:'Open incomplete task'},
      {role:'assistant',content:'Draft',provisionalAnswer:true},
      {role:'user',content:'Completed task'},
      {role:'assistant',content:'Completed answer'},
    ]};
    const original=JSON.stringify(source);
    const result=importWorkspace(JSON.stringify({version:1,records:[{chat:source}]}),current);
    const imported=Object.values(result.chats).find(chat=>chat.legacySourceId==='legacy')!;
    expect(imported.title).toBe('Старый DD');
    expect(imported.archived).toBe(true);
    expect(imported.messages.map(message=>message.content)).toEqual(['Completed task','Completed answer']);
    expect(JSON.stringify(result)).not.toContain('private-key');
    expect(JSON.stringify(source)).toBe(original);
    const restored=parseWorkspace(JSON.parse(JSON.stringify(result)));
    expect(Object.keys(importWorkspace(JSON.stringify([source]),restored).chats)).toHaveLength(2);
    expect(()=>importWorkspace(JSON.stringify([source,source]),current)).toThrow('повторяется идентификатор');
  });
});

describe('working with conversations', () => {
  it('forks up to a message and deep-copies attachments, sources, tool results and editable artifacts', () => {
    const state = fixture(); const original = Object.values(state.chats)[0];
    original.messages.push({ role: 'user', content: 'Later' }, { role: 'assistant', content: 'Later answer' });
    original.sources[3] = [{ title: 'later', url: 'https://example.com/later', snippet: '' }];
    original.artifactEdits = { '1:text': 'edited', '3:text': 'later' };
    const snapshot = JSON.stringify(original);
    const branch = forkChat(original, 1);
    expect(branch.id).not.toBe(original.id); expect(branch.messages).toHaveLength(2);
    expect(branch.sources[3]).toBeUndefined(); expect(branch.toolContexts[1]).toBe('tool evidence');
    expect(branch.artifactEdits).toEqual({ '1:text': 'edited' });
    branch.attachments[0][0].text = 'changed';
    expect(JSON.stringify(original)).toBe(snapshot);
    expect(() => forkChat(original, -1)).toThrow();
  });
  it('searches both titles and message contents case-insensitively', () => {
    const chat = Object.values(fixture().chats)[0];
    expect(searchChats([chat], 'ЕДИНОРОГ')[0].snippet).toContain('единорог');
    expect(searchChats([chat], 'настройки')).toHaveLength(1);
    expect(searchChats([chat], 'другое')).toEqual([]);
  });
  it('builds project context only from the selected project', () => {
    const project = Object.values(fixture().projects)[0];
    expect(projectContext(project)).toContain('Используй TypeScript');
    expect(projectContext(project)).toContain('локальное приложение');
    expect(projectContext()).toBe('');
  });
  it('exports a readable Markdown conversation with its real sources', () => {
    const chat = Object.values(fixture().chats)[0];
    expect(exportChat(chat)).toContain('# Настройки'); expect(exportChat(chat)).toContain('## Вы');
    expect(exportChat(chat)).toContain('https://example.com/docs');
  });
});

it('migrates legacy chat routes from the last explicit provider, preserving orphaned selections and local-only replies',()=>{
 const state=parseWorkspace({providerId:'removed',model:'old-id',chats:{a:{messages:[],generationModels:{1:{provider:'Ollama (Локально)',model:'local'},3:{provider:'DabsteB',model:'Локальный калькулятор'}}},b:{messages:[],modelSelection:{connectionId:'missing',modelId:'same'}},c:{messages:[],generationModels:{1:{provider:'Unknown service',model:'opaque'}}}}});
 expect(state.providerId).toBe('removed');expect(state.model).toBe('old-id');expect(state.chats.a.modelSelection).toEqual(modelRef('ollama','local'));expect(state.chats.b.modelSelection?.connectionId).toBe('missing');expect(state.chats.c.modelSelectionIssue).toContain('Выберите подключение');expect(state.chats.c.generationModels[1].model).toBe('opaque');
 const restored=parseWorkspace(JSON.parse(JSON.stringify(state)));expect(restored.chats.a.modelSelection).toEqual(state.chats.a.modelSelection);expect(restored.chats.b.modelSelection).toEqual(state.chats.b.modelSelection);
});

it('recovers registered legacy generations while leaving ordinary Markdown and the text model alone',()=>{
  const chat=newChat();
  chat.messages=[{role:'user',content:'Сделай фото'},{role:'assistant',content:'![Изображение 1](https://example.org/a(1).png)'},
    {role:'user',content:'Покажи пример'},{role:'assistant',content:'![Изображение 1](https://example.org/other.png)'}];
  chat.generationModels[1]={provider:'Медиа',model:'image-only'};
  chat.steps[1]=[{kind:'action',text:'Генерация изображения'},{kind:'observation',text:'Медиа API вернул результат'}];
  const state={...EMPTY_STATE,chats:{[chat.id]:chat}};
  const restored=parseWorkspace(state).chats[chat.id];
  expect(restored.media).toEqual({1:['https://example.org/a(1).png']});
  expect(restored.messages[1].content).toContain('(asset:generated-0)');
  expect(restored.messages[3].content).toBe(chat.messages[3].content);
  expect(restored.modelSelection).toBeUndefined();
  expect(restored.modelSelectionIssue).toBeUndefined();
  expect(forkChat(restored,0).media).toEqual({});
  expect(forkChat(restored,1).media).toEqual(restored.media);
  chat.messages[1].content='![Изображение 1](file:///invalid.png)';
  expect(parseWorkspace(state).chats[chat.id].media).toEqual({});
});
