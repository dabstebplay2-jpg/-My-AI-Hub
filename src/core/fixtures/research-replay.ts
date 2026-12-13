import {fallbackPlan} from '../research/planner';
import type {ResearchReport, WebDocument} from '../research/types';
import {EMPTY_STATE, newChat, parseWorkspace} from '../workspace';

const date = '2026-01-01T00:00:00Z';
export function syntheticComparisonReport(long = false): ResearchReport {
  const question = 'Сравни Ollama, llama.cpp и LM Studio по HTTP API и Function Calling';
  const entries = [
    {name:'Ollama', domain:'ollama.fixture.example',text:'Ollama provides an HTTP API and a tools field for supported models in this exercise.'},
    {name:'llama.cpp',domain:'llamacpp.fixture.example',text:'llama.cpp serves a local HTTP API with an optional chat template for function calling in this exercise.'},
    {name:'LM Studio',domain:'lmstudio.fixture.example',text:'LM Studio offers an OpenAI-compatible HTTP API. This synthetic guide illustrates structured tool calls.'},
  ];
  const documents: WebDocument[] = entries.map(({name,domain,text}) => ({
    url:'https://'+domain+'/api',title:name+' API fixture',text:long?Array.from({length:28},(_,index)=>'Section '+(index+1)+'. '+text).join('\n'):text,
    status:'read',retrievedAt:date,pages:1,tables:[],headings:[],
  }));
  return {
    id:'synthetic-comparison',mode:'smart',plan:fallbackPlan(question),documents,
    sources:documents.map((doc,index)=>({id:index+1,url:doc.url,title:doc.title,snippet:entries[index].text,score:4,quality:'secondary',readStatus:'read',retrievedAt:date})),
    evidence:documents.map((doc,index)=>({id:'fixture-'+(index+1),sourceId:index+1,url:doc.url,text:entries[index].text,kind:'excerpt',numbers:[]})),
    images:[],videos:[],gaps:[],conflicts:[],providers:[],steps:[],status:'complete',startedAt:date,finishedAt:date,requests:0,paidRequests:0,
  };
}

export function syntheticUnreadReport(): ResearchReport {
  const report = syntheticComparisonReport();
  const url = 'https://catalog.fixture.example/subject';
  return {
    ...report,id:'synthetic-unread',plan:fallbackPlan('Кто такой Флинс в Genshin Impact?'),status:'partial',documents:[],evidence:[],
    sources:[{id:1,title:'Архив тестового каталога',url,snippet:'Неподтверждённое утверждение об озвучке',retrievedAt:date,score:1,quality:'secondary',readStatus:'unavailable'}],
    images:[{id:'fixture-image',kind:'image',title:'Тестовая иллюстрация',url:'https://catalog.fixture.example/image.png',sourceUrl:url,provider:'fixture'}],
    videos:[{id:'fixture-video',kind:'video',title:'Тестовая видеозапись',url:'https://catalog.fixture.example/video',sourceUrl:url,provider:'fixture'}],
    gaps:['В этом тесте статья недоступна'],
  };
}

export function syntheticRestoredChat() {
  const chat = newChat();
  chat.messages = [
    {role:'user', content:'Проверь, что предыдущий поиск был сохранён.'},
    {role:'assistant', content:'В тестовом ответе упомянут учебный каталог.'},
  ];
  chat.toolContexts = {1:'Учебный источник: https://catalog.fixture.example/article. Это тестовое подтверждение.'};
  const state = {...EMPTY_STATE,chats:{[chat.id]:chat},activeChatId:chat.id};
  return parseWorkspace(JSON.parse(JSON.stringify(state))).chats[chat.id];
}
