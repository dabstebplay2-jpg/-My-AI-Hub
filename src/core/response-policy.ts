import type {TaskIntent} from './intent';
import {DEFAULT_RESPONSE_INSTRUCTIONS,type AnswerStyle} from './types';
import {chatSystemInstructions} from './request-context';
import {temporalPrompt} from './time-context';
import {responseStructurePrompt} from './response-document';
export type ResponseDepth='auto'|'brief'|'detailed';
export interface ResponsePlan {depth:'brief'|'standard'|'detailed';desiredOutputTokens:number;sections:string[];prompt:string}
export function responsePolicy(intent:TaskIntent,preference:ResponseDepth='auto',style:AnswerStyle='balanced',responseInstructions=DEFAULT_RESPONSE_INSTRUCTIONS):ResponsePlan{
  const briefMatches=[...intent.question.matchAll(/кратк(?:о|ий|ая|ое|ие|ую|ого|ой)(?=$|[^\p{L}])|коротко|в двух словах|briefly|short answer/giu)];const detailedMatches=[...intent.question.matchAll(/подробно|разв[её]рнуто|полноценн|in detail|comprehensive/giu)];
  const briefAt=briefMatches.at(-1)?.index??-1,detailedAt=detailedMatches.at(-1)?.index??-1;
  const explicitBrief=briefAt>=0&&briefAt>detailedAt;const explicitDetailed=detailedAt>=0&&detailedAt>briefAt;
  const mode=explicitBrief?'brief':explicitDetailed?'detailed':preference==='auto'?style==='concise'?'brief':style==='detailed'?'detailed':'auto':preference;
  const simple=['conversation','calculation','clock'].includes(intent.goal);
  const depth=simple?'brief':mode==='brief'?'brief':mode==='detailed'||intent.complexity==='complex'?'detailed':'standard';
  const sections=depth==='detailed'?intent.aspects:[];
  const prompt=[
    /[а-яё]/iu.test(intent.rootQuestion)?'Отвечай по-русски. Иноязычные названия сохраняй, поисковые запросы могут быть на другом языке.':'',
    intent.subject?'Целевая сущность: '+intent.subject.name+'; контекст: '+(intent.subject.domain||'не установлен')+'. Идентификацию и игровые/продуктовые свойства проверяй по прочитанным источникам. Предыдущий ответ ассистента не является доказательством. Если имя или возможность сборки не подтверждены, не придумывай гайд; дай установленную часть или уточни название.':'',
    'Отвечай естественно и по существу. Приветствие уместно только в начале разговора. Не добавляй шаблонное вступление, обязательный вопрос или заключение к простому ответу.',
    'Оформляй ответ для быстрого чтения: сначала коротко сформулируй главную мысль, затем раздели разные подтемы на смысловые Markdown-заголовки. Абзацы делай короткими, обычно 1–3 предложения; перечисления из нескольких пунктов оформляй списком, шаги — нумерованным списком, сравнения — настоящей таблицей. Выделяй жирным только ключевые термины и выводы. Не превращай простой вопрос в отчёт с заголовками и не повторяй вывод в конце.',
    'Используй возможности Markdown, которые поддерживает чат: заголовки, списки, таблицы, ссылки, цитаты и блоки кода. Для таблицы выбирай несколько коротких колонок, чтобы она читалась и на узком экране. Добавляй эмодзи редко и только когда они помогают быстро просканировать ответ.',
    responseInstructions,
    intent.exploratory?'Это первый этап знакомства с широкой темой: сначала кратко сообщи, что надёжно установлено после поиска, не пытайся охватить всю тему, затем задай один конкретный вопрос с 2–4 направлениями, выведенными из самой темы и найденных сведений. Не используй фиксированный список направлений для всех запросов.':'',
    !simple?'Начинай с ответа на основной вопрос. Группируй факты по смыслу; не пересказывай страницы по очереди. Один факт объясняй один раз. Для сопоставимых критериев предпочитай таблицу, для действий — шаги. Сохраняй числа, единицы, названия и условия источников. Не копируй сырые выдержки, оглавления, навигацию и рекламные фразы: выбери существенное, сведи повторы и поставь ссылку рядом с утверждением.':'',
    responseStructurePrompt(intent.question),
    depth==='brief'?'Дай короткий достаточный ответ. Для арифметики достаточно результата.':depth==='detailed'?'Дай полноценный практический ответ: объясни существенные детали, ограничения и выбор. Используй разделы или таблицу, если они помогают. Не подменяй гайд несколькими общими фразами. Не растягивай ответ повторениями.':'Объясни достаточно для понимания, с примером при необходимости.',
    sections.length?'Покрой подтверждённые аспекты: '+sections.join('; ')+'. Если аспект не установлен, прямо обозначь пробел.':'',
    intent.goal==='news'?'Для каждой публикации укажи её установленную дату YYYY-MM-DD и источник. Отличай событие от аналитической статьи: описание существующего стандарта не означает его появления на этой неделе. Недатированные, старые и непроверенные события не выдавай за свежие. Если поиск уже выполнен и не дал результатов, сообщи именно об этом, а не об отсутствии интернета.':'',
    intent.followUp&&intent.needsFreshness?'Пользователь исправляет актуальность предыдущего ответа. Перед новым ответом обязательно выполни новый веб-поиск по последней версии или периоду, который запросил пользователь. Предыдущие результаты используй только для понимания темы; не цитируй и не повторяй их как доказательство актуальности. Ищи источники с датой обновления и подтверждением нужной версии. Если страницу нельзя прочитать, попробуй другой свежий источник; если доступны только поисковые сниппеты, ясно обозначь это ограничение и не утверждай больше, чем в них написано.':'',
    intent.goal==='guide'?'Различай сведения источника и собственный совет. Названия предметов, команд, значения и ограничения бери из материалов нужного раздела; не переноси их из соседней категории. Не объявляй один вариант обязательным без прямого основания. Если текущая версия не проверена, обозначь это.':'',
    intent.expected==='table'?'Представь сравнимые сведения в таблице; неподтверждённые значения обозначь явно.':'',
    style==='teacher'?'Объясняй последовательно, с понятным примером.':style==='coder'?'Для технического ответа приведи применимые детали и проверяемый пример кода.':'',
  ].filter(Boolean).join('\n');
  return {depth,desiredOutputTokens:simple?intent.goal==='calculation'?256:512:depth==='brief'?1024:depth==='detailed'?8192:3072,sections,prompt};
}
export function initialResponse(intent:TaskIntent):string{
  if(intent.exploratory&&intent.groups.includes('web')){const greeting=/^(?:привет|здравствуй|hello|hi)(?=$|[\s,.!?])/iu.test(intent.rootQuestion)?'Привет! ':'';return greeting+'Сначала проверю, что именно стоит за этой темой, и кратко сориентирую по найденному. Потом уточню, какое направление разобрать подробнее.';}
  if(intent.complexity!=='complex'&&!intent.needsFreshness)return '';
  const greeting=/^(?:привет|здравствуй|hello|hi)(?=$|[\s,.!?])/iu.test(intent.rootQuestion)?'Привет! ':'';
  const subject=intent.entities.filter(e=>e.domain).map(e=>e.name).join(', ')||intent.entities.map(e=>e.name).join(', ');
  return greeting+(intent.goal==='guide'?`Проверю материалы${subject?' о '+subject:''} и подготовлю практический гайд.`:intent.goal==='news'?`Поищу новости по вашей теме${intent.time?' за период '+intent.time.startDate+' — '+intent.time.endDate:''} и проверю даты публикаций.`:intent.goal==='comparison'?`Сопоставлю${subject?' '+subject:' варианты'} по запрошенным критериям и отмечу ограничения источников.`:'Проверю источники и подготовлю ответ по подтверждённым сведениям.');
}
export function composeResponseSystem(intent:TaskIntent,plan:ResponsePlan,options:{globalInstructions:string;mode?:string;directory?:string|null;initialReaction?:boolean;additional?:string[]}):string{
  return [chatSystemInstructions({groups:new Set(intent.groups),globalInstructions:'',noWeb:intent.noWeb,mode:options.mode,directory:options.directory}),temporalPrompt(),options.globalInstructions,plan.prompt,intent.followUp?'Контекст уточнения: '+intent.searchTopic:'',options.initialReaction?'Начальная реакция уже показана. Не повторяй её и приветствие; переходи к содержательному ответу.':'',...(options.additional||[])].filter(Boolean).join('\n\n');
}
