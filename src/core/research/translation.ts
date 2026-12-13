export function faithfulTranslation(source:string,value:unknown,maxLength:number):value is string {
  if(typeof value!=='string'||!value.trim()||value.length>maxLength)return false;
  if((value.match(/\b\d+(?:[.,]\d+)?\b/g)||[]).some(number=>!source.includes(number)))return false;
  const original=source.toLowerCase();
  return !(value.match(/[A-Za-z][A-Za-z\d+#._-]{1,}/g)||[]).some(token=>!original.includes(token.toLowerCase()));
}
