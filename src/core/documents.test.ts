import {describe,expect,it} from 'vitest';
import {attachmentContext,attachmentId,identifyAttachments,makeDocument,readAttachment,restoreDocument,DOCUMENT_LIMIT} from './documents';
import {parseFile} from './fileParser';
import {parseWorkspace} from './workspace';
import {responseAssets} from './response-assets';

describe('verbatim UTF-8 attachments',()=>{
  it.each([
    ['script.py','def f():\r\n    a = 1\r\n\r\n    return a\r\n'],
    ['long.json',JSON.stringify({name:'x'.repeat(4100)})],
    ['data.csv','\uFEFFname,value\r\n"  x ","line\r\n\r\n  two"\r\n'],
    ['note.txt','a'.repeat(3999)+'🌐  \n'],
  ])('keeps the original source for preview, context, tools and reload of %s',async(name,text)=>{
    const parsed=await parseFile(new File([text],name));
    expect(parsed.type).toBe('text');
    expect(parsed.content).toBe(text);
    const document=restoreDocument(JSON.parse(JSON.stringify(parsed.document)))!;
    const files=[{name,type:'text/plain',text:parsed.content,document}];
    expect(attachmentContext(files)).toContain(text);
    const {fragments}=JSON.parse(readAttachment(files,document.id));
    expect(fragments.map((part:{text:string})=>part.text).join('')).toBe(text);
    for(const {text:part} of fragments)expect(part).not.toMatch(/[\uD800-\uDBFF]$/);
  });

  it('warns when the final fragment only partly fits, without warning at the exact limit',()=>{
    const make=(tail:string)=>makeDocument('log.txt','txt',[
      {kind:'paragraph',text:'A'},{kind:'paragraph',text:'X'.repeat(DOCUMENT_LIMIT-1)+tail},
    ]);
    expect(make('').warnings).toEqual([]);
    const clipped=make('Z');
    expect(clipped.characters).toBe(DOCUMENT_LIMIT);
    expect(clipped.warnings[0]).toContain('не прочитана');
  });
});

describe('attachment identity across turns',()=>{
  const output=(text:string)=>({name:'Вывод терминала.txt',type:'text/plain',text});
  it('resolves a later same-name attachment from its own prompt even after restart',()=>{
    const first=identifyAttachments([output('первый')]);
    const second=identifyAttachments([output('второй')]);
    const id=attachmentId(second[0],0);
    expect(id).not.toBe(attachmentId(first[0],0));
    expect(attachmentContext(second)).toContain(id);
    const restored=parseWorkspace({chats:{c:{messages:[],attachments:{0:first,2:second}}}}).chats.c.attachments;
    const all=Object.values(restored).flat();
    expect(responseAssets(all)[1].id).toBe(id);
    expect(JSON.parse(readAttachment(all,id)).fragments[0].text).toBe('второй');
  });
  it('keeps historical asset links numbered across the entire chat',()=>{
    const attachments={0:[output('первый')],2:[output('второй')]};
    const restored=parseWorkspace({chats:{c:{messages:[],attachments}}}).chats.c.attachments;
    expect(attachmentContext(restored[2])).toContain('attachment_2');
    expect(JSON.parse(readAttachment(Object.values(restored).flat(),'attachment_2')).fragments[0].text).toBe('второй');
  });
});
