import type { ChatSession } from './types';
import { messageText } from './router';
import {parseFragment,serialize,type DefaultTreeAdapterTypes} from 'parse5';
import type {PythonFile} from './coding';

export interface Artifact { id: string; name: string; language: string; content: string; messageIndex: number;uiId?:string;binary?:string }
export function validPythonFiles(value:unknown):PythonFile[]|null {
  if(!Array.isArray(value)||value.length>32)return null;
  const files:PythonFile[]=[];
  let total=0;
  for(const entry of value){
    if(!entry||typeof entry!=='object')return null;
    const {name,base64}=entry as Partial<PythonFile>;
    if(typeof name!=='string'||!name||name.length>240||/[\\/:*?"<>|\x00-\x1f]/u.test(name)||/[ .]$/u.test(name)
      ||typeof base64!=='string'||base64.length%4!==0||base64.length>700000
      ||!/^[a-zA-Z\d+/]*={0,2}$/u.test(base64))return null;
    total+=base64.length;
    if(total>3*1024*1024)return null;
    files.push({name,base64});
  }
  return files;
}
export function chatArtifacts(chat?: ChatSession): Artifact[] {
  if (!chat) return [];
  const artifacts: Artifact[] = [];
  chat.messages.forEach((message, messageIndex) => {
    if (message.role !== 'assistant') return;
    const content = messageText(message.content);
    let block = 0;let uiBlock=0;
    const matches = [...content.matchAll(/^(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)^\1\s*$/gm)];
    for (const match of matches) {
      block++;
      const info = match[2].trim().split(/\s+/);
      const language = info[0] || 'text';
      const extension = ({ javascript: 'js', typescript: 'ts', python: 'py', markdown: 'md', text: 'txt' } as Record<string, string>)[language] || language.replace(/[^a-z0-9]/gi, '') || 'txt';
      const filename = info.find(value => /\.[a-z\d]{1,8}$/i.test(value))?.replace(/[\\/:*?"<>|]/g, '-') || `code-${messageIndex + 1}-${block}.${extension}`;
      const id = `${messageIndex}:code:${block}`;
      artifacts.push({ id, name: language==='dabsteb-ui'?`interactive-${messageIndex+1}.json`:filename, language, content: chat.artifactEdits[id] ?? match[3].replace(/\n$/, ''), messageIndex,...(language==='dabsteb-ui'?{uiId:`${messageIndex}:ui:${++uiBlock}`}:{}) });
    }
    if (content.trim()) {
      const id = `${messageIndex}:text`;
      artifacts.push({ id, name: `answer-${messageIndex + 1}.md`, language: 'markdown', content: chat.artifactEdits[id] ?? content, messageIndex });
    }
    chat.pythonFiles?.[messageIndex]?.forEach((file,index)=>artifacts.push({
      id:`${messageIndex}:python:${index+1}`,name:file.name,language:'binary',content:'',binary:file.base64,messageIndex,
    }));
  });
  return artifacts;
}

export function htmlPreview(source: string): string {
  // CSP blocks resource fetches, while sanitization also removes navigations,
  // which connect-src alone does not restrict (links and meta refresh).
  const fragment=parseFragment(source,{scriptingEnabled:false});
  const blocked=new Set(['script','iframe','frame','frameset','object','embed','base','meta','link','template','animate','set','animatemotion','animatetransform']);
  function clean(parent:DefaultTreeAdapterTypes.ParentNode){
    parent.childNodes=parent.childNodes.filter(node=>{
      if(!('tagName' in node))return true;
      if(blocked.has(node.tagName.toLowerCase()))return false;
      node.attrs=node.attrs.filter(attribute=>!/^on/i.test(attribute.name)&&!['srcdoc','target','ping','action','formaction','download','srcset'].includes(attribute.name.toLowerCase())&&(attribute.name.toLowerCase()!=='href'||attribute.value.startsWith('#')&&['use','lineargradient','radialgradient','pattern','filter','textpath'].includes(node.tagName.toLowerCase())));
      clean(node);return true;
    });
  }
  clean(fragment);
  // Opaque-origin iframe + no scripts, forms, connections, external resources or navigation.
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'"><style>body{font-family:system-ui;margin:24px;color:#202124;overflow-wrap:anywhere}img{max-width:100%}</style></head><body>${serialize(fragment)}</body></html>`;
}
