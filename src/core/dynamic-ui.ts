import {interactiveResponseIntent} from './presentation-intent';
import {calculate,FORMULA_FUNCTIONS} from './calculator';
import {compileFinanceUI} from './finance-ui';
import {compileKingdomUI,KINGDOM_UI_PROMPT} from './kingdom-ui';

export type UIValue=string|number|boolean;
export type UIValues=Record<string,UIValue>;
export type UIAtom=UIValue|{ref:string};
export interface UINode {
  type:'card'|'text'|'table'|'chart'|'input'|'toggle'|'slider'|'button'|'progress'|'tabs'|'details'|'calculation'|'image'|'file';
  asset?:string;caption?:string;
  id?:string;label?:string;text?:string;value?:UIAtom;bind?:string;format?:'currency'|'number'|'percent';
  min?:number;max?:number;step?:number;inputType?:'number'|'text';
  children?:UINode[];tabs?:{label:string;children:UINode[]}[];
  columns?:string[];rows?:UIAtom[][];series?:{label:string;value:UIAtom}[];
  action?:{type:'reset'}|{type:'set';values:UIValues}|{type:'update';expressions:Record<string,string>};
  visibleWhen?:{ref:string;op:'gt'|'lt'|'eq';value:number|boolean|string};
}
export interface UIDocument {version:1;title:string;state:UIValues;computed?:Record<string,string>;components:UINode[]}
export interface UIBlock {id:string;source:string;document:UIDocument;start:number;end:number}
export function interactiveAnswerIntent(text:string):boolean {return interactiveResponseIntent(text);}
const safeKey=(key:string)=>/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(key)&&!['constructor','prototype','__proto__'].includes(key);
const obj=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype;
const scalar=(value:unknown):value is UIValue=>typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value)&&Math.abs(value)<=1e15||typeof value==='string'&&value.length<=2000;
function keys(value:Record<string,unknown>,allowed:string[]){const unknown=Object.keys(value).filter(key=>!allowed.includes(key));if(unknown.length)throw new Error('Неизвестное поле схемы: '+unknown.join(', ')+'. Разрешены: '+allowed.join(', '));}
function values(value:unknown):asserts value is UIValues {if(!obj(value)||Object.keys(value).length>40||Object.entries(value).some(([key,item])=>!safeKey(key)||!scalar(item)))throw new Error('Некорректное состояние');}

export function validateUIDocument(raw:unknown):UIDocument {
  if(!obj(raw)||raw.version!==1||typeof raw.title!=='string'||raw.title.length>160)throw new Error('Неподдерживаемая схема интерфейса');
  keys(raw,['version','title','state','computed','components']);values(raw.state);
  const state=raw.state;
  const computed=raw.computed??{};
  if(!obj(computed)||Object.keys(computed).length>30)throw new Error('computed должен быть объектом до 30 строковых формул.');
  for(const [key,value] of Object.entries(computed))if(!safeKey(key)||Object.hasOwn(state,key)||typeof value!=='string'||value.length>300)throw new Error(`Некорректное вычисление: computed.${key}. Требуется строковая формула до 300 символов; числовые константы храни в state, не дублируй имена state.`);
  const available=new Set([...Object.keys(state),...Object.keys(computed)]);
  const atom=(value:unknown)=>{if(scalar(value))return;if(!obj(value)||Object.keys(value).length!==1||typeof value.ref!=='string'||!available.has(value.ref))throw new Error('Некорректная ссылка');};
  let count=0;const ids=new Set<string>();
  const common=['type','id','label','visibleWhen'];
  const fields:Record<UINode['type'],string[]>={image:['asset','caption'],file:['asset','caption'],card:['text','children','value','format'],text:['text','value','format'],table:['columns','rows'],chart:['series','format'],input:['bind','inputType','min','max','step'],toggle:['bind'],slider:['bind','min','max','step','format'],button:['action'],progress:['value','max','format'],tabs:['tabs'],details:['children'],calculation:['value','format','text']};
  function nodes(items:unknown,depth:number):void {
    if(!Array.isArray(items)||depth>6||items.length>80)throw new Error('Слишком большой интерфейс');
    for(const item of items){
      if(++count>100||!obj(item)||typeof item.type!=='string'||!Object.hasOwn(fields,item.type))throw new Error('Неизвестный компонент');
      const type=item.type as UINode['type'];keys(item,[...common,...fields[type]]);
      for(const key of ['label','text','id'])if(item[key]!==undefined&&(typeof item[key]!=='string'||(item[key] as string).length>(key==='text'?4000:160)))throw new Error('Некорректный текст');
      if(item.id!==undefined){if(ids.has(item.id as string))throw new Error('Повтор идентификатора');ids.add(item.id as string);}
      if(item.format!==undefined&&!['currency','number','percent'].includes(item.format as string))throw new Error('Неизвестный формат');
      if(item.value!==undefined)atom(item.value);
      if(type==='image'||type==='file'){
        if(typeof item.asset!=='string'||!/^[A-Za-z0-9:_-]{1,160}$/.test(item.asset))throw new Error('Компоненту нужен идентификатор существующего материала');
        if(item.caption!==undefined&&(typeof item.caption!=='string'||item.caption.length>1000))throw new Error('Слишком длинная подпись');
      }
      if(item.visibleWhen!==undefined){const condition=item.visibleWhen;if(!obj(condition))throw new Error('Некорректное условие');keys(condition,['ref','op','value']);if(typeof condition.ref!=='string'||!available.has(condition.ref)||!['gt','lt','eq'].includes(condition.op as string)||!scalar(condition.value))throw new Error('Некорректное условие');}
      if(['input','toggle','slider'].includes(type)){
        if(typeof item.bind!=='string'||!Object.hasOwn(state,item.bind))throw new Error('Поле не связано с состоянием');
        if(type==='toggle'&&typeof state[item.bind]!=='boolean')throw new Error('Переключатель ожидает boolean');
        if(type==='input'&&item.inputType==='text'&&typeof state[item.bind]!=='string')throw new Error('Текстовое поле ожидает string');
        if((type==='slider'||type==='input'&&item.inputType!=='text')&&typeof state[item.bind]!=='number')throw new Error('Числовое поле ожидает number');
        if(item.inputType!==undefined&&!['number','text'].includes(item.inputType as string))throw new Error('Неизвестный тип поля');
      }
      for(const key of ['min','max','step'])if(item[key]!==undefined&&(typeof item[key]!=='number'||!Number.isFinite(item[key])||Math.abs(item[key] as number)>1e15))throw new Error('Некорректный диапазон');
      if(typeof item.min==='number'&&typeof item.max==='number'&&item.min>item.max||typeof item.step==='number'&&item.step<=0)throw new Error('Некорректный диапазон');
      if(type==='table'){
        if(!Array.isArray(item.columns)||!item.columns.length||item.columns.length>12||item.columns.some(label=>typeof label!=='string'||label.length>200)||!Array.isArray(item.rows)||item.rows.length>200)throw new Error('Некорректная таблица');
        for(const row of item.rows){if(!Array.isArray(row)||row.length!==item.columns.length)throw new Error('Некорректная строка');row.forEach(atom);}
      }
      if(type==='chart'){
        if(!Array.isArray(item.series)||item.series.length>32||!item.series.length)throw new Error('Некорректный график');
        for(const entry of item.series){if(!obj(entry)||typeof entry.label!=='string'||entry.label.length>160)throw new Error('Некорректная серия');keys(entry,['label','value']);atom(entry.value);}
      }
      if(type==='button'){
        if(!obj(item.action)||!['reset','set','update'].includes(item.action.type as string))throw new Error('Кнопка не имеет разрешённого действия');
        keys(item.action,item.action.type==='reset'?['type']:item.action.type==='update'?['type','expressions']:['type','values']);
        if(item.action.type==='set'){values(item.action.values);if(Object.keys(item.action.values).some(key=>!Object.hasOwn(state,key)||typeof state[key]!==typeof (item.action as {values:UIValues}).values[key]))throw new Error('Кнопка меняет неизвестное поле');}
        if(item.action.type==='update'){
          const expressions=item.action.expressions;
          if(!obj(expressions)||!Object.keys(expressions).length||Object.keys(expressions).length>40)throw new Error('Некорректное изменение состояния');
          for(const [key,formula] of Object.entries(expressions))if(!Object.hasOwn(state,key)||typeof state[key]!=='number'||typeof formula!=='string'||formula.length>300)throw new Error('Изменять формулой можно только числовые поля состояния');
        }
      }
      if(type==='tabs'){
        if(!Array.isArray(item.tabs)||!item.tabs.length||item.tabs.length>8)throw new Error('Некорректные вкладки');
        for(const tab of item.tabs){if(!obj(tab)||typeof tab.label!=='string'||tab.label.length>160)throw new Error('Некорректная вкладка');keys(tab,['label','children']);nodes(tab.children,depth+1);}
      }
      if(type==='details'&&!item.children)throw new Error('Пустой раздел');
      if(item.children!==undefined)nodes(item.children,depth+1);
    }
  }
  nodes(raw.components,0);
  const document=raw as unknown as UIDocument;
  evaluateUI(document,{}); // Reject cycles and unsupported formulas before mounting React.
  const validateActions=(nodes:UINode[])=>{for(const node of nodes){if(node.action?.type==='update')applyUIAction(document,{},node.action);if(node.children)validateActions(node.children);for(const tab of node.tabs||[])validateActions(tab.children);}};
  validateActions(document.components);
  return document;
}

function uiFormula(formula:string,resolve:(name:string)=>UIValue):number{
  if(/[{}]/.test(formula))throw new Error('Формула computed не принимает {{имя}} или {ref}. Используй income-expenses, имена без скобок. {{имя}} разрешено только в text.');
  const expression=formula.replace(/\b[A-Za-z_]\w*\b/g,(name:string,offset:number)=>{if(FORMULA_FUNCTIONS.has(name)&&/^\s*\(/.test(formula.slice(offset+name.length)))return name;const value=resolve(name);if(typeof value!=='number')throw new Error('В вычислении нужны числа');return `(${value})`;});
  return calculate(expression);
}
export function applyUIAction(document:UIDocument,saved:UIValues,action:NonNullable<UINode['action']>):UIValues{
  if(action.type==='reset')return {...document.state};
  if(action.type==='set')return {...saved,...action.values};
  const before=evaluateUI(document,saved);
  const changes:UIValues={};
  for(const [key,formula] of Object.entries(action.expressions)){
    const value=uiFormula(formula,name=>before[name]);
    if(!Number.isFinite(value)||Math.abs(value)>1e15)throw new Error('Результат действия выходит за допустимые границы');
    changes[key]=value;
  }
  const after={...saved,...changes};evaluateUI(document,after);return after;
}

export function evaluateUI(document:UIDocument,saved:UIValues):UIValues {
  const state:UIValues={...document.state};
  for(const [key,value] of Object.entries(saved))if(Object.hasOwn(state,key)&&typeof value===typeof state[key]&&scalar(value))state[key]=value;
  const active=new Set<string>();
  const resolve=(key:string):UIValue=>{
    if(Object.hasOwn(state,key))return state[key];
    const formula=document.computed?.[key];if(!formula||active.has(key))throw new Error('Цикл или неизвестная переменная: '+key);
    active.add(key);
    const value=uiFormula(formula,resolve);active.delete(key);state[key]=value;return value;
  };
  for(const key of Object.keys(document.computed||{}))resolve(key);
  return state;
}
export function resolveAtom(atom:UIAtom|undefined,state:UIValues):UIValue {return atom&&typeof atom==='object'?state[atom.ref]??'':atom??'';}
export function formatUI(value:UIValue,format?:UINode['format']):string {
  if(typeof value!=='number')return String(value);
  return new Intl.NumberFormat('ru-RU',format==='currency'?{style:'currency',currency:'RUB',maximumFractionDigits:0}:format==='percent'?{style:'percent',maximumFractionDigits:1}:{maximumFractionDigits:2}).format(value);
}
export function extractUIBlocks(content:string,messageIndex:number):UIBlock[]{
  const blocks:UIBlock[]=[];let block=0;
  for(const match of content.matchAll(/^```dabsteb-ui\s*\r?\n([\s\S]*?)^```\s*$/gm)){
    const id=`${messageIndex}:ui:${++block}`;
    try {if(match[1].length>60000)continue;const document=parseUIJSON(match[1]);blocks.push({id,document,source:match[0],start:match.index!,end:match.index!+match[0].length});}catch{/* Invalid/unknown versions remain readable Markdown. */}
  }
  return blocks;
}
export function parseUIJSON(source:string):UIDocument {
  let raw:unknown;
  try {raw=JSON.parse(source);}catch{
    // Some small models omit only the opening quote of a known JSON key.
    // This bounded syntax correction never evaluates text; the full strict schema still applies.
    const normalized=source.replace(/([,{]\s*)(version|title|state|computed|components|type|id|label|text|value|bind|format|min|max|step|inputType|children|tabs|columns|rows|series|action|values|visibleWhen|ref|op)"\s*:/g,'$1"$2":');
    raw=JSON.parse(normalized);
  }
  return validateUIDocument(obj(raw)&&raw.template==='finance'?compileFinanceUI(raw):obj(raw)&&raw.template==='kingdoms'?compileKingdomUI(raw):raw);
}

const BASE_DYNAMIC_UI_PROMPT=`Интерактивные ответы DabsteB. Для бюджета и накоплений ПРЕДПОЧИТАЙ короткий шаблон, передавай его JSON-строкой в document: {"version":1,"template":"finance","title":"План накоплений","income":92000,"expenses":[{"label":"Расходы","amount":66500}],"saved":18000,"targets":[{"label":"Компьютер","amount":120000},{"label":"Резерв","amount":30000}]}. Приложение само создаёт редактируемые поля, верные связанные формулы, диаграмму, срок и сброс. Категории расходов и цели — любые из запроса, до 16; saved и targets можно опустить для обычного бюджета. Не добавляй state/computed/components к короткому шаблону. Это предпочтительный формат для небольших моделей. Для иных интерактивных задач используй полную схему ниже. Используй схему, когда пользователь просит калькулятор, менять значения, сравнивать сценарии, мини-страницу или HTML-подобный виджет прямо в чате и интерактивные поля помогают решить задачу. Сначала дай короткое объяснение, затем встрой самодостаточный интерактивный блок. Для обычного общения и статичного объяснения используй Markdown. Не превращай простой ответ в приложение. Для интерактивного ответа вызови доступный инструмент dabsteb-ui с document — строкой JSON этой схемы; если провайдер не предлагает инструмент, создай один блок \`\`\`dabsteb-ui с коротким JSON {"version":1,"title":"Название","state":{"budget":65000,"rent":24000,"food":12000,"transport":5000,"subscriptions":4000},"computed":{"spent":"rent+food+transport+subscriptions","balance":"budget-spent"},"components":[{"type":"input","label":"Бюджет","bind":"budget","min":0},{"type":"input","label":"Жильё","bind":"rent","min":0},{"type":"input","label":"Продукты","bind":"food","min":0},{"type":"input","label":"Транспорт","bind":"transport","min":0},{"type":"input","label":"Подписки","bind":"subscriptions","min":0},{"type":"calculation","label":"Остаток","value":{"ref":"balance"},"format":"currency"},{"type":"chart","format":"currency","series":[{"label":"Расходы","value":{"ref":"spent"}},{"label":"Остаток","value":{"ref":"balance"}}]},{"type":"text","text":"Расходы превышают бюджет","visibleWhen":{"ref":"balance","op":"lt","value":0}},{"type":"button","label":"Сбросить","action":{"type":"reset"}}]}. Адаптируй значения и подписи к запросу. computed — арифметика + - * /, скобки, ceil(x), floor(x), round(x), abs(x), min(a,b), max(a,b) и имена числовых state/computed. Для срока накопления используй ceil(max(0,target-saved)/monthly), если monthly положителен; при нуле не обещай достижимый срок. Значения динамических элементов — {"ref":"имя"}; всё связанное должно использовать refs. Доступны card/text (text,children,value), input (bind,inputType:number|text,min,max,step), toggle(bind:boolean), slider(bind,min,max,step), button(action:reset|set с values|update с expressions:{имяПоля:формула}). update вычисляет все изменения одновременно по состоянию до нажатия; например {"type":"update","expressions":{"turn":"turn+1","food":"max(0,food+production-consumption)"}}. Это позволяет делать небольшие пошаговые симуляторы и счётчики; сохраняются все поля state. Не обещай физику, генеративную графику, звук или сложный игровой движок, которых здесь нет, progress(value,max), chart(series:[{label,value}]), table(columns:[строки],rows:[[значения]]), tabs(tabs:[{label,children}]), details(children), calculation(value,format:currency|number|percent). Текст поддерживает {{имя}}. Версия 1. В схеме нет произвольного HTML, JavaScript, React, команд, URL или обработчиков: используй только проверенные компоненты. Для документов/HTML/исходного кода используй обычный блок с языком и именем файла: он станет артефактом.`;



export const DYNAMIC_UI_PROMPT=KINGDOM_UI_PROMPT+BASE_DYNAMIC_UI_PROMPT;
export function dynamicUIPrompt(text:string):string{return /королевств|kingdom/iu.test(text)?DYNAMIC_UI_PROMPT:BASE_DYNAMIC_UI_PROMPT;}
