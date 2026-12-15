import {DOCUMENT_LIMIT,htmlDocumentBlocks,makeDocument,type AttachedDocument,type DocumentFragment} from './documents';

export interface ParsedFile {name:string;type:'image'|'text'|'error';content?:string;dataUrl?:string;error?:string;document?:AttachedDocument}
const textExtensions=new Set(['txt','md','markdown','json','csv','tsv','yaml','yml','xml','html','htm','css','js','ts','tsx','jsx','rs','py','log','dat','ini','toml','sql']);

export async function parseFile(file:File):Promise<ParsedFile>{
  const ext=file.name.split('.').pop()?.toLowerCase()||'';
  try{
    if(file.size>20*1024*1024)throw new Error('Файл превышает 20 МБ. Разделите его на части.');
    const imageTypes:Record<string,string>={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif'};
    if(imageTypes[ext]){
      const imageFile=new File([await file.arrayBuffer()],file.name,{type:imageTypes[ext]});
      const dataUrl=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(new Error('Ошибка чтения изображения'));reader.readAsDataURL(imageFile);});
      return {name:file.name,type:'image',dataUrl};
    }
    let blocks:Omit<DocumentFragment,'id'>[]=[];
    let pages:number|undefined;
    let verbatim=false;
    const warnings:string[]=[];
    if(ext==='pdf'){
      const pdfjs=await import('pdfjs-dist');
      pdfjs.GlobalWorkerOptions.workerSrc=new URL('pdfjs-dist/build/pdf.worker.min.mjs',import.meta.url).toString();
      const loading=pdfjs.getDocument({data:await file.arrayBuffer()});
      const pdf=await loading.promise;
      try{
        pages=pdf.numPages;let size=0;
        for(let number=1;number<=Math.min(pages,500);number++){
          const page=await pdf.getPage(number);const content=await page.getTextContent();
          const text=content.items.map(item=>'str' in item?item.str+('hasEOL' in item&&item.hasEOL?'\n':' '):'').join('').trim();
          if(text)blocks.push(...text.split(/\n\s*\n/).map(text=>({kind:'paragraph' as const,text,page:number})));
          else warnings.push(`Страница ${number}: текстовый слой отсутствует. OCR не выполнялся.`);
          size+=text.length;page.cleanup();
          if(size>=DOCUMENT_LIMIT||number===500&&number<pages){warnings.push(`Извлечены только первые ${number} из ${pages} страниц из-за ограничения объёма.`);break;}
        }
      }finally{await loading.destroy();}
    }else if(ext==='docx'){
      const {default:mammoth}=await import('mammoth');
      const result=await mammoth.convertToHtml({arrayBuffer:await file.arrayBuffer()});
      blocks=htmlDocumentBlocks(result.value);
      if(result.messages.length)warnings.push('Некоторые элементы DOCX могли быть преобразованы с потерями; изображения и сложная вёрстка не извлекались.');
    }else if(ext==='xlsx'||ext==='xls'){
      const XLSX=await import('xlsx');
      const workbook=XLSX.read(await file.arrayBuffer(),{type:'array',sheetRows:10001,cellFormula:false,cellHTML:false,cellStyles:false,bookVBA:false});
      for(const name of workbook.SheetNames.slice(0,30)){
        const sheet=workbook.Sheets[name];
        if(sheet['!ref']){const range=XLSX.utils.decode_range(sheet['!ref']);if(range.e.c>63||range.e.r>9999){range.e.c=Math.min(range.e.c,63);range.e.r=Math.min(range.e.r,9999);sheet['!ref']=XLSX.utils.encode_range(range);warnings.push(`Лист «${name}»: чтение ограничено 64 столбцами и 10000 строками.`);}}
        blocks.push({kind:'heading',text:`Лист: ${name}`},{kind:'table',text:XLSX.utils.sheet_to_csv(sheet)});
        if(sheet['!fullref'])warnings.push(`Лист «${name}» ограничен первыми 10000 строками.`);
      }
      if(workbook.SheetNames.length>30)warnings.push('Обработаны первые 30 листов.');
    }else{
      if(!textExtensions.has(ext)&&!file.type.startsWith('text/'))throw new Error(`Формат .${ext} не поддерживается. Используйте PDF, DOCX, TXT, MD, JSON, CSV, XLSX или изображение.`);
      const data=await file.arrayBuffer();
      let text:string;
      try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data);}catch{throw new Error('Не удалось прочитать UTF-8. Сохраните текст в UTF-8; бинарные файлы не анализируются как текст.');}
      if(text.includes('\0'))throw new Error('Файл содержит бинарные данные.');
      // Preserve source indentation, line endings and delimiters across fragments.
      verbatim=true;
      blocks=[{kind:'paragraph',text}];
    }
    const document=makeDocument(file.name,ext,blocks,pages,verbatim);
    document.warnings.push(...warnings.slice(0,30));
    if(!document.fragments.length)throw new Error(ext==='pdf'?'В PDF не найден текстовый слой. OCR пока недоступен. Прикрепите текстовую версию или изображения страниц.':'В файле не найдено читаемого текста.');
    return {name:file.name,type:'text',content:document.fragments.map(block=>block.text).join(verbatim?'':'\n\n'),document};
  }catch(error){return {name:file.name,type:'error',error:error instanceof Error?error.message:String(error)};}
}
