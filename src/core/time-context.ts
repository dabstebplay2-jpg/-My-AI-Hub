export interface SystemTime {now:string;date:string;localTime:string;timeZone:string;utcOffsetMinutes:number}
export interface TimeRange {kind:'day'|'calendar-week'|'rolling'|'month'|'after'|'before'|'between';start?:string;end:string;startDate?:string;endDate:string;timeZone:string;label:string}
const parts=(date:Date,zone:string)=>Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(date).map(p=>[p.type,p.value]));
export function systemTime(now=new Date(),timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone):SystemTime{
  const p=parts(now,timeZone);const utc=Date.UTC(+p.year,+p.month-1,+p.day,+p.hour,+p.minute,+p.second);
  return {now:now.toISOString(),date:`${p.year}-${p.month}-${p.day}`,localTime:`${p.hour}:${p.minute}:${p.second}`,timeZone,utcOffsetMinutes:Math.round((utc-Math.floor(now.getTime()/1000)*1000)/60000)};
}
export function calendarAdd(date:string,days:number):string{const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);}
export function dayStart(date:string,zone:string):Date{
  const target=Date.parse(date+'T00:00:00Z');let guess=target;
  for(let i=0;i<4;i++){const offset=systemTime(new Date(guess),zone).utcOffsetMinutes;const next=target-offset*60000;if(next===guess)break;guess=next;}
  return new Date(guess);
}
export function timeRange(question:string,clock=systemTime()):TimeRange|undefined{
  const q=question.toLowerCase(),today=clock.date,zone=clock.timeZone,now=Date.parse(clock.now);
  const range=(kind:TimeRange['kind'],start:string|undefined,end:string,label:string):TimeRange=>({kind,start,end,startDate:start?systemTime(new Date(start),zone).date:undefined,endDate:systemTime(new Date(Date.parse(end)-1),zone).date,timeZone:zone,label});
  const start=(d:string)=>dayStart(d,zone).toISOString();
  const dated=q.replace(/\b(\d{1,2})\.(\d{1,2})\.(20\d{2})\b/g,
    (_,day,month,year)=>year+'-'+month.padStart(2,'0')+'-'+day.padStart(2,'0'));
  const dates=(dated.match(/\b20\d{2}-\d{2}-\d{2}\b/g)||[]).filter(d=>{
    const parsed=Date.parse(d);
    return Number.isFinite(parsed)&&new Date(parsed).toISOString().slice(0,10)===d;
  });
  if(dates.length){
    const [first,second]=dates;
    const prefix=dated.slice(0,dated.indexOf(first)).trimEnd();
    if(second&&/(?:^|\s)(?:с|from|между|between)$/u.test(prefix))return range('between',start(first),start(calendarAdd(second,1)),dates.join(' — '));
    if(/(?:^|\s)(?:с|после|after|since|from)$/u.test(prefix)){
      const exclusive=/(?:после|after)$/u.test(prefix);
      return range('after',start(exclusive?calendarAdd(first,1):first),clock.now,(exclusive?'После ':'С ')+first);
    }
    if(/(?:^|\s)(?:до|по|before|as of|по состоянию на)$/u.test(prefix))return range('before',undefined,start(calendarAdd(first,1)),'По '+first);
    if(/(?:^|\s)(?:за|на|on)$/u.test(prefix)||/новост|latest news|recent announcements/u.test(q)){
      return range('day',start(first),start(calendarAdd(first,1)),first);
    }
  }
  if(/вчера|\byesterday\b/u.test(q)){const d=calendarAdd(today,-1);return range('day',start(d),start(today),'Вчера');}
  if(/сегодня|\btoday\b/u.test(q))return range('day',start(today),clock.now,'Сегодня');
  if(/более\s+свеж|посвеж|поновее|свежее|more recent|fresher/u.test(q))return range('rolling',new Date(now-86400000).toISOString(),clock.now,'Последние 24 часа');
  if(/(?:на |за |в )?(?:эт[уаой]+|текущ[уюейая]+)\s+недел|\bthis week\b/u.test(q)){
    const day=new Date(today+'T12:00:00Z').getUTCDay();return range('calendar-week',start(calendarAdd(today,-((day+6)%7))),clock.now,'Текущая календарная неделя');
  }
  if(/прошл[уюойая]+\s+недел|\blast week\b/u.test(q)){const day=new Date(today+'T12:00:00Z').getUTCDay(),monday=calendarAdd(today,-((day+6)%7));return range('calendar-week',start(calendarAdd(monday,-7)),start(monday),'Прошлая календарная неделя');}
  if(/прошл[оы]м?\s+месяц|прошл[ыо][йм]\s+месяц|\blast month\b/u.test(q)){const end=today.slice(0,7)+'-01',d=new Date(end+'T12:00:00Z');d.setUTCMonth(d.getUTCMonth()-1);return range('month',start(d.toISOString().slice(0,10)),start(end),'Прошлый календарный месяц');}
  const rolling=q.match(/(?:последни[ехй]\s+|last\s+|past\s+)(\d+|семь|семи|seven|три|three)\s*(?:дн[яей]|days?)/u);
  const days=rolling?({'семь':7,'семи':7,seven:7,'три':3,three:3}[rolling[1]]||Number(rolling[1])):/недел|\bweek\b/u.test(q)?7:/месяц|\bmonth\b/u.test(q)?30:undefined;
  if(days&&days>0&&days<=36600)return range('rolling',new Date(now-days*86400000).toISOString(),clock.now,`Последние ${days} дней`);
  if(/новост|latest news|recent announcements|более свеж|поновее/u.test(q))return range('rolling',new Date(now-7*86400000).toISOString(),clock.now,'Последние семь дней');
  return;
}
export function dateInRange(value:string|undefined,range:TimeRange):boolean{
  if(!value)return false;
  // A provider's date-only value is a local calendar date, not UTC midnight.
  if(/^\d{4}-\d{2}-\d{2}$/.test(value)){
    if(range.start&&value===range.startDate&&Date.parse(range.start)>dayStart(value,range.timeZone).getTime())return false;
    return (!range.startDate||value>=range.startDate)&&value<=range.endDate;
  }
  const n=Date.parse(value);return Number.isFinite(n)&&(!range.start||n>=Date.parse(range.start))&&n<Date.parse(range.end);
}
export function temporalPrompt(clock=systemTime()):string{
  const weekday=new Intl.DateTimeFormat('ru-RU',{timeZone:clock.timeZone,weekday:'long',day:'numeric',month:'long',year:'numeric'}).format(new Date(clock.now));
  return `Текущая местная дата пользователя: ${weekday} (${clock.date}); время ${clock.localTime}, часовой пояс ${clock.timeZone} (UTC${clock.utcOffsetMinutes>=0?'+':''}${clock.utcOffsetMinutes/60}). Это достоверный системный контекст; не угадывай дату по знаниям модели. Относительные даты считай от него. Упоминай текущую дату в ответе, когда она помогает понять актуальность; дату получения страницы не выдавай за дату публикации.`;
}
export function restoreTimeRange(value:unknown):TimeRange|undefined{
  if(!value||typeof value!=='object')return;const v=value as Partial<TimeRange>;
  if(!['day','calendar-week','rolling','month','after','before','between'].includes(v.kind||'')||typeof v.end!=='string'||!Number.isFinite(Date.parse(v.end))||typeof v.timeZone!=='string'||v.start&&(!Number.isFinite(Date.parse(v.start))||Date.parse(v.start)>=Date.parse(v.end)))return;
  try{return {kind:v.kind!,start:v.start,end:v.end,startDate:v.start?systemTime(new Date(v.start),v.timeZone).date:undefined,endDate:systemTime(new Date(Date.parse(v.end)-1),v.timeZone).date,timeZone:v.timeZone,label:typeof v.label==='string'?v.label.slice(0,100):''};}catch{return;}
}
