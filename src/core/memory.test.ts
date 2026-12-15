import {describe,it,expect,vi,afterEach} from 'vitest';
import {newChat,exportWorkspace,importWorkspace,EMPTY_STATE} from './workspace';
import {learnMemories,recallChats,normalizeMemories,verifiedMemories,suggestMemories} from './memory';
import {streamChat} from './providers/openai-compatible';
vi.mock('./providers/openai-compatible',()=>({streamChat:vi.fn()}));
afterEach(()=>vi.resetAllMocks());
const chat=(id:string,text:string)=>({...newChat(),id,title:id,messages:[{role:'user' as const,content:text}]});
describe('durable memories and cross-chat recall',()=>{
 it('finds a Cyril conversation past 100 newer chats including spelling normalization',()=>{
  const old=chat('old','Киррил это имба, мы играли вместе');const recent=Object.fromEntries(Array.from({length:110},(_,i)=>['c'+i,chat('c'+i,'Случайное обсуждение '+i)]));
  expect(recallChats({old,...recent},'Можешь посмотреть, говорили мы про Киррила и что он имба?','c109')[0]).toMatchObject({chatId:'old',text:expect.stringContaining('Киррил')});
  expect(recallChats({old},'помнишь Кирилла?',null)[0].chatId).toBe('old');
 });
 it('returns no matches for absent content and excludes current chat',()=>{
  expect(recallChats({old:chat('old','Кирилл имба')},'помнишь Кирилла','old')).toEqual([]);
  expect(recallChats({old:chat('old','Луна')},'говорили про Гамбург',null)).toEqual([]);
 });
 it('retrieves history only from the active project or personal chats when a scope is supplied',()=>{
  const chats={
   personal:chat('personal','Материалы для доклада про телескоп'),
   selected:{...chat('selected','Чертёж телескопа'),projectId:'p1'},
   other:{...chat('other','Модель телескопа'),projectId:'p2'},
   current:{...chat('current','Тест телескопа'),projectId:'p1'},
  };
  expect(recallChats(chats,'Помнишь телескоп?',null,null).map(item=>item.chatId)).toEqual(['personal']);
  expect(recallChats(chats,'Помнишь телескоп?','current','p1').map(item=>item.chatId)).toEqual(['selected']);
 });
 it('saves explicit preferences, suppresses duplicates and preserves forgotten tombstones',()=>{
  const first=learnMemories([],'Мне нравится играть в Genshin.','c',{});expect(first).toHaveLength(1);
  expect(learnMemories(first,'Мне нравится играть в Genshin.','other',{})).toHaveLength(1);
  const forgotten=first.map(m=>({...m,text:'',disabled:true}));expect(learnMemories(forgotten,'Мне нравится играть в Genshin.','other',{})).toEqual(forgotten);
 });
 it('learns a recurring game interest only after multiple user messages',()=>{
  expect(learnMemories([],'Что в Genshin?', 'new', {})).toEqual([]);
  expect(learnMemories([],'Что в Genshin?', 'new', {a:chat('a','Геншин патч'),b:chat('b','Genshin артефакты')})).toContainEqual(expect.objectContaining({id:'interest-genshin'}));
 });
 it('does not turn a key or sensitive data into automatic memory',()=>{
  for(const text of ['Запомни пароль foobar','Меня зовут sk-secret-token','Запомни мой диагноз','Запомни номер карты 1111222233334444'])expect(learnMemories([],text,'c',{})).toEqual([]);
 });
 it('rejects unsupported model claims and accepts two exact user quotes',()=>{
  const evidence=[{text:'Давай обсудим астрономию',chatId:'a'},{text:'Хочу снова обсудить астрономию',chatId:'b'}];
  expect(verifiedMemories([{text:'Пользователь интересуется футболом',evidence:['любит футбол','играет в футбол']}],evidence)).toEqual([]);
  expect(verifiedMemories([{text:'Пользователь часто обсуждает астрономию',evidence:evidence.map(e=>e.text)}],evidence)).toHaveLength(1);
  expect(verifiedMemories([{text:'Пользователь интересуется астрономией',evidence:[evidence[0].text]}],evidence)).toEqual([]);
 });
 it('uses bounded evidence for other recurring interests and treats failed extraction as optional',async()=>{
  const chats={a:chat('a','Хочу обсудить астрофотографию'),b:chat('b','Снова про астрофотографию'),c:chat('c','Объективы и астрофотография')};
  vi.mocked(streamChat).mockImplementation(async function*(){yield {type:'content',text:JSON.stringify([{text:'Пользователь часто обсуждает астрофотографию',evidence:['Хочу обсудить астрофотографию','Снова про астрофотографию']}])};});
  expect(await suggestMemories(chats,'Вернемся к астрофотографии','d',{endpoint:'https://fixture.test',model:'fixture'})).toHaveLength(1);
  vi.mocked(streamChat).mockImplementation(async function*(){throw new Error('offline');});
  expect(await suggestMemories(chats,'Продолжим','d',{endpoint:'https://fixture.test',model:'fixture'})).toEqual([]);
 });
 it('round-trips memory and remaps source chats on import without duplicating stable IDs',()=>{
  const old=chat('old','Кирилл имба'),memories=learnMemories([],'Я предпочитаю короткие ответы','old',{});
  const state={...EMPTY_STATE,chats:{old},memories};const merged=importWorkspace(exportWorkspace(state),{...EMPTY_STATE,chats:{},projects:{}});
  expect(merged.memories![0].sourceChat).not.toBe('old');expect(merged.chats[merged.memories![0].sourceChat]).toBeTruthy();
  expect(importWorkspace(exportWorkspace(state),state).memories).toHaveLength(1);
  expect(normalizeMemories([{id:'x',text:1},null])).toEqual([]);
 });
});

it('requires distinct quotes with real sources in different user messages', () => {
  const evidence = [{ text: 'Давай обсудим астрономию', chatId: 'a' }, { text: 'Хочу снова обсудить астрономию', chatId: 'b' }];
  const verify = (quotes: string[]) => verifiedMemories([{ text: 'Пользователь предпочитает футбол', evidence: quotes }], evidence);
  expect(verify(['астрономию', 'несуществующая цитата'])).toEqual([]);
  expect(verify(['астрономию', '  астрономию'])).toEqual([]);
  expect(verify(['Давай обсудим', 'Давай обсудим астрономию'])).toEqual([]);
  const result = verify(evidence.map(row => row.text));
  expect(result).toHaveLength(1);
  expect(normalizeMemories(result)[0]).toMatchObject({ pending: true, disabled: true });
});
