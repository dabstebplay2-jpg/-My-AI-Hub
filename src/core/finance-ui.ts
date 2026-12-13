import type {UIDocument,UINode} from './dynamic-ui';

// A small, versioned input format for local models. This compiles into the same
// audited component catalog; there is no generated JavaScript or second runtime.
export function compileFinanceUI(raw:Record<string,unknown>):UIDocument{
  const allowed=['version','template','title','income','expenses','saved','targets'];
  const unknown=Object.keys(raw).filter(key=>!allowed.includes(key));
  if(unknown.length||raw.version!==1||raw.template!=='finance')throw new Error('Неизвестные поля финансового шаблона: '+unknown.join(', '));
  const amount=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=1e12;
  if(!amount(raw.income)||raw.saved!==undefined&&!amount(raw.saved)||typeof raw.title!=='string'||raw.title.length>160)throw new Error('Для finance нужны title, неотрицательные income и saved.');
  const entries=(value:unknown,name:string):{label:string;amount:number}[]=>{
    if(!Array.isArray(value)||value.length>16)throw new Error(name+': нужен массив до 16 категорий {label,amount}.');
    return value.map(row=>{if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).some(key=>!['label','amount'].includes(key))||typeof row.label!=='string'||row.label.length>120||!amount(row.amount))throw new Error(name+': ожидается {label:строка,amount:число}.');return row;});
  };
  const expenses=entries(raw.expenses,'expenses'),targets=entries(raw.targets||[],'targets');
  const state:UIDocument['state']={income:raw.income};
  const computed:Record<string,string>={spent:expenses.map((_,index)=>'expense'+index).join('+')||'0',balance:'income-spent'};
  const components:UINode[]=[{type:'input',label:'Доход',bind:'income',min:0}];
  expenses.forEach((entry,index)=>{const bind='expense'+index;state[bind]=entry.amount;components.push({type:'input',label:entry.label,bind,min:0});});
  components.push({type:'calculation',label:'Расходы',value:{ref:'spent'},format:'currency'},{type:'calculation',label:'Остаток в месяц',value:{ref:'balance'},format:'currency'},{type:'chart',label:'Бюджет',format:'currency',series:[{label:'Расходы',value:{ref:'spent'}},{label:'Остаток',value:{ref:'balance'}}]},{type:'text',text:'Расходы превышают доход.',visibleWhen:{ref:'balance',op:'lt',value:0}});
  if(targets.length){
    state.saved=raw.saved as number||0;components.push({type:'input',label:'Уже накоплено',bind:'saved',min:0});
    targets.forEach((entry,index)=>{const bind='target'+index;state[bind]=entry.amount;components.push({type:'input',label:entry.label,bind,min:0});});
    computed.target=targets.map((_,index)=>'target'+index).join('+');computed.needed='max(0,target-saved)';computed.months='ifpositive(balance,ceil(needed/balance),0)';
    components.push({type:'calculation',label:'Общая цель',value:{ref:'target'},format:'currency'},{type:'calculation',label:'Осталось накопить',value:{ref:'needed'},format:'currency'},{type:'calculation',label:'Срок, месяцев',value:{ref:'months'},visibleWhen:{ref:'balance',op:'gt',value:0}},{type:'text',text:'При нулевом или отрицательном остатке срок накопления не определён.',visibleWhen:{ref:'balance',op:'lt',value:0.000000001}});
  }
  components.push({type:'button',label:'Сбросить',action:{type:'reset'}});
  return {version:1,title:raw.title,state,computed,components};
}
