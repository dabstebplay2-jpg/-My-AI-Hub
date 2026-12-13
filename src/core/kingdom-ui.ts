import type {UIDocument,UINode} from './dynamic-ui';

export const KINGDOM_UI_PROMPT='Для симулятора семи королевств используй короткий формат document: {"version":1,"template":"kingdoms","title":"Семь королевств","kingdoms":[{"name":"Название","food":1000,"gold":500,"population":100,"production":120},...ровно 7 объектов]}. Подставь семь разных названий и начальные числа сценария, многоточие не включай в JSON. Приложение создаст обзор, выбор королевства, редактирование ресурсов, настройки налогов/потребления/роста, кнопку следующего хода и сброс. Один ход обновляет ВСЕ семь королевств. Это учебная числовая модель без армий, дипломатии, карты, звука или графического движка; не обещай эти функции. Не добавляй к короткому формату state/computed/components. ';

export function compileKingdomUI(raw:Record<string,unknown>):UIDocument{
  if(raw.version!==1||raw.template!=='kingdoms'||Object.keys(raw).some(key=>!['version','template','title','kingdoms'].includes(key)))throw new Error('Для kingdoms разрешены только version:1, template:kingdoms, title, kingdoms.');
  if(typeof raw.title!=='string'||raw.title.length>160||!Array.isArray(raw.kingdoms)||raw.kingdoms.length!==7)throw new Error('Для kingdoms нужны title и ровно 7 королевств.');
  const kingdoms=raw.kingdoms.map(row=>{
    if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).some(key=>!['name','food','gold','population','production'].includes(key))||typeof row.name!=='string'||!row.name.trim()||row.name.length>80)throw new Error('Королевство: нужны name, food, gold, population, production.');
    for(const key of ['food','gold','population','production'])if(typeof row[key]!=='number'||!Number.isFinite(row[key])||row[key]<0||row[key]>1e9)throw new Error('Ресурсы королевства должны быть числами от 0 до 1 000 000 000.');
    return row as {name:string;food:number;gold:number;population:number;production:number};
  });
  if(new Set(kingdoms.map(row=>row.name.trim())).size!==7)throw new Error('Названия семи королевств должны различаться.');
  const state:UIDocument['state']={turn:0,taxRate:0.05,consumption:1,growth:0.01};
  const expressions:Record<string,string>={turn:'turn+1'};
  const rows:NonNullable<UINode['rows']>=[];
  const tabs:NonNullable<UINode['tabs']>=[];
  kingdoms.forEach((kingdom,index)=>{
    const food='food'+index,gold='gold'+index,population='population'+index,production='production'+index;
    Object.assign(state,{[food]:kingdom.food,[gold]:kingdom.gold,[population]:kingdom.population,[production]:kingdom.production});
    expressions[food]=`max(0,${food}+${production}-${population}*consumption)`;
    expressions[gold]=`${gold}+floor(${population}*taxRate)`;
    expressions[population]=`floor(ifpositive(${food}+${production}-${population}*consumption,${population}*(1+growth),${population}*0.95))`;
    rows.push([kingdom.name,{ref:food},{ref:gold},{ref:population},{ref:production}]);
    tabs.push({label:kingdom.name,children:[{type:'input',label:'Еда · '+kingdom.name,bind:food,min:0},{type:'input',label:'Золото · '+kingdom.name,bind:gold,min:0},{type:'input',label:'Население · '+kingdom.name,bind:population,min:0},{type:'input',label:'Производство · '+kingdom.name,bind:production,min:0}]});
  });
  const components:UINode[]=[
    {type:'text',text:'Учебная пошаговая модель. Еда = запасы + производство − население × потребление. Золото растёт на округлённый вниз налог. При достатке еды население растёт; при нехватке уменьшается на 5%. Все изменения хода считаются одновременно. Армии и дипломатия не моделируются.'},
    {type:'calculation',label:'Ход',value:{ref:'turn'}},
    {type:'slider',label:'Налог на жителя',bind:'taxRate',min:0,max:1,step:0.01},
    {type:'slider',label:'Потребление еды на жителя',bind:'consumption',min:0,max:3,step:0.1},
    {type:'slider',label:'Рост населения за ход',bind:'growth',min:0,max:0.1,step:0.01,format:'percent'},
    {type:'button',label:'Следующий ход',action:{type:'update',expressions}},
    {type:'button',label:'Сбросить',action:{type:'reset'}},
    {type:'tabs',label:'Королевства',tabs:[{label:'Обзор',children:[{type:'table',label:'Ресурсы всех королевств',columns:['Королевство','Еда','Золото','Население','Производство'],rows},{type:'chart',label:'Запасы еды',series:kingdoms.map((kingdom,index)=>({label:kingdom.name,value:{ref:'food'+index}}))}]},...tabs]},
  ];
  return {version:1,title:raw.title,state,components};
}
