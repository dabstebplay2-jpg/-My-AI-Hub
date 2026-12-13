// A bounded arithmetic parser. Expressions never reach eval, Function or a shell.
export const FORMULA_FUNCTIONS=new Set(['ceil','floor','round','abs','min','max','ifpositive']);
export function calculate(expression:string):number {
 const compact=expression.replace(/\s+/g,'').replace(/×/g,'*').replace(/÷/g,'/');
 const source=/[A-Za-z]+\(/.test(compact)?compact.replace(/;/g,','):compact.replace(/,/g,'.');
 if(!source||source.length>1200)throw new Error('Введите выражение до 1200 символов.');
 let at=0,depth=0;
 function primary():number {
  if(++depth>64)throw new Error('Слишком много вложенных выражений.');
  let value:number;
  const name=source.slice(at).match(/^[A-Za-z]+(?=\()/)?.[0];
  if(name){
   if(!FORMULA_FUNCTIONS.has(name))throw new Error('Неизвестная функция: '+name);
   at+=name.length+1;const args=[sum()];
   while(source[at]===','){at++;if(args.length>=12)throw new Error('Слишком много аргументов.');args.push(sum());}
   if(source[at++]!==')')throw new Error('Не закрыта скобка функции.');
   if(name==='ifpositive'?args.length!==3:!['min','max'].includes(name)&&args.length!==1)throw new Error('Неверное число аргументов функции.');
   switch(name){case 'ifpositive':value=args[0]>0?args[1]:args[2];break;case 'ceil':value=Math.ceil(args[0]);break;case 'floor':value=Math.floor(args[0]);break;case 'round':value=Math.round(args[0]);break;case 'abs':value=Math.abs(args[0]);break;case 'min':value=Math.min(...args);break;default:value=Math.max(...args);}
  }else if(source[at]==='('){at++;value=sum();if(source[at++]!==')')throw new Error('Не закрыта скобка');}
  else{const match=source.slice(at).match(/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/i);if(!match)throw new Error('Поддерживаются числа, скобки, арифметика, ceil/floor/round/abs/min/max.');at+=match[0].length;value=Number(match[0]);}
  while(source[at]==='%'){value/=100;at++;}depth--;return value;
 }
 function power():number {const value=primary();if(source.startsWith('**',at)){at+=2;return value**unary();}if(source[at]==='^'){at++;return value**unary();}return value;}
 function unary():number {if(source[at]==='+'){at++;return unary();}if(source[at]==='-'){at++;return -unary();}return power();}
 function product():number {let value=unary();while(source[at]==='*'||source[at]==='/'){const op=source[at++],right=unary();value=op==='*'?value*right:value/right;}return value;}
 function sum():number {let value=product();while(source[at]==='+'||source[at]==='-'){const op=source[at++],right=product();value=op==='+'?value+right:value-right;}return value;}
 const value=sum();if(at!==source.length)throw new Error('В выражении есть неподдерживаемые символы.');if(!Number.isFinite(value))throw new Error('Результат не является конечным числом. Проверьте деление на ноль и степень.');return value;
}
