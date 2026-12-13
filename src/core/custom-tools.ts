import { request, safeWebUrl } from './native';
export interface HttpTool { id:string; name:string; endpoint:string; method:'GET'|'POST'; enabled:boolean; queryField:string; responsePath:string; key?:string; keyHeader?:string; prefix?:string; local?:boolean; parameters?:Record<string,unknown> }
export function atPath(value:unknown,path:string):unknown{return path.split('.').filter(Boolean).reduce<unknown>((data,key)=>data&&typeof data==='object'&&Object.hasOwn(data,key)?(data as Record<string,unknown>)[key]:undefined,value);}
export async function runHttpTool(tool:HttpTool,input:string,signal?:AbortSignal):Promise<unknown>{
 if(!tool.enabled)throw new Error('Инструмент выключен');const safe=safeWebUrl(tool.endpoint);if(!safe)throw new Error('Нужен HTTP/HTTPS endpoint без логина и пароля в URL');
 const url=new URL(safe); const headers:Record<string,string>={'Content-Type':'application/json'};if(tool.key)headers[tool.keyHeader||'Authorization']=(tool.prefix??'Bearer ')+tool.key;
 const parameters={...tool.parameters,[tool.queryField||'q']:input};if(tool.method==='GET')for(const [field,value]of Object.entries(parameters))url.searchParams.set(field,typeof value==='string'?value:JSON.stringify(value));
 const res=await request(url,{method:tool.method,headers,...(tool.method==='POST'?{body:JSON.stringify(parameters)}:{}),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000)});
 if(!res.ok)throw new Error(`Инструмент ${tool.name}: HTTP ${res.status}`);let body=await res.text();if(body.length>2_000_000)throw new Error('Ответ инструмента слишком большой');if(tool.key&&tool.key.length>=4)body=body.replaceAll(tool.key,'[ключ скрыт]');let data:unknown;try{data=JSON.parse(body);}catch{data=body;}const result=tool.responsePath?atPath(data,tool.responsePath):data;if(result===undefined)throw new Error('Указанный путь результата отсутствует в ответе API');return result;
}
