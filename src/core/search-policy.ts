import type { Source } from './types';

// Personal conversation does not acquire external facts just because the globe is enabled.
export function isConversationalRequest(value: string): boolean {
  const text = cleanSearchIntent(value).replace(/[?!.,:;…]+$/g, '').trim().toLowerCase();
  return !text || /^(?:(?:а\s+)?что\s+(?:ты|вы)\s+(?:умеешь|умеете|можешь|можете)(?:\s+делать)?|(?:ты|вы)\s+что\s+(?:умеешь|умеете|можешь|можете)|чем\s+(?:(?:ты|вы)\s+)?(?:можешь|можете)\s+(?:мне\s+)?помочь|(?:какие|каковы)\s+(?:у\s+тебя\s+|твои\s+|ваши\s+)?(?:возможности|функции)|кто\s+(?:ты|вы)|(?:о\s+себе|про\s+себя)|что\s+ты\s+за\s+(?:модель|помощник)|what\s+can\s+you\s+do|who\s+are\s+you|tell\s+me\s+about\s+yourself|how\s+can\s+you\s+help(?:\s+me)?)$/i.test(text);
}

// Shared by planning, retrieval and rendering, including sources saved by older app versions.
export function cleanSearchIntent(value: string): string {
  let text = value.replace(/\s+/g, ' ').trim();
  const prefix = /^(?:(?:привет(?:ик)?|здравствуй(?:те)?|добрый (?:день|вечер)|доброе утро|hello|hi|hey|пожалуйста|please|спасибо|thanks|как дела|how are you|можешь(?: ли ты)?|не мог(?:ла)? бы ты|расскажи(?: мне)?|подскажи(?: мне)?|найди(?: мне)?|поищи|найти|ищи|поиск|search(?: the web)?|look up|в интернете|в сети|онлайн|информацию о|информацию про)(?=$|[\s,!.?:;—-]))[\s,!.?:;—-]*/i;
  while (prefix.test(text)) text = text.replace(prefix, '').trim();
  if (/^(?:как (?:у тебя|твои|ваши) дела|как ты|как вы|спасибо большое|большое спасибо|good morning|good evening)[.!?]*$/i.test(text)) return '';
  return text.slice(0, 2000);
}

export function searchVersions(text: string): string[] {
  // A localized calendar date such as 17.11.2026 is not a software/game version.
  const withoutDottedDates = text.replace(/\b\d{1,2}\.\d{1,2}\.20\d{2}\b/g, ' ');
  return [...new Set(withoutDottedDates.match(/\d+(?:\.\d+){1,2}/g) || [])];
}

const ALIASES: { pattern: RegExp; name: string; variants: RegExp }[] = [
  { pattern: /генш[ие]н|genshin/i, name: 'Genshin Impact', variants: /генш[ие]н|genshin/i },
  { pattern: /хонкай|honkai/i, name: 'Honkai', variants: /хонкай|honkai/i },
  { pattern: /майнкрафт|minecraft/i, name: 'Minecraft', variants: /майнкрафт|minecraft/i },
  { pattern: /тайпскрипт|typescript/i, name: 'TypeScript', variants: /тайпскрипт|typescript/i },
  { pattern: /пайтон|питон|python/i, name: 'Python', variants: /пайтон|питон|python/i },
  { pattern: /реакт|\breact\b/i, name: 'React', variants: /реакт|\breact\b/i },
  { pattern: /\btauri\b/i, name: 'Tauri', variants: /\btauri\b/i },
];

export function technicalSearch(text: string): boolean {
  return ALIASES.some(alias => alias.pattern.test(text)) || /\b(?:tauri|windows|linux|software|game|api|sdk|javascript|node|ollama)\b|игр|софт|программ|обновлен|патч|баннер|версии|технолог/i.test(text);
}

export function fallbackSearchQuery(intent: string): string {
  let text = cleanSearchIntent(intent);
  for (const alias of ALIASES) text = text.replace(new RegExp('(?:' + alias.pattern.source + ')[а-яё]*', 'gi'), alias.name);
  const dictionary: [RegExp, string][] = [
    [/баннер[а-яё]*/gi, 'banners'], [/персонаж[а-яё]*/gi, 'characters'], [/расписани[а-яё]*/gi, 'schedule'],
    [/дат[а-яё]* выход[а-яё]*/gi, 'release date'], [/утеч[а-яё]*|слив[а-яё]*/gi, 'leaks'],
    [/патч[а-яё]*/gi, 'patch notes'], [/обновлен[а-яё]*/gi, 'update'], [/верси[а-яё]*/gi, 'version'],
  ];
  for (const [pattern, replacement] of dictionary) text = text.replace(pattern, replacement);
  return text.replace(/\s+/g, ' ').trim();
}

export function isSafeSource(source: Source): boolean {
  try {
    const url = new URL(source.url);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    if (/porn|bokep|xnxx|xvideos|xhamster|redtube|youporn|(^|[.-])(?:sex|xxx|hentai|adult)(?:[.-]|$)/i.test(host)) return false;
    const text = `${decodeURIComponent(url.pathname)} ${source.title} ${source.snippet}`;
    return !/porn|bokep|\b(?:xxx|hentai|sex videos?|sex cams?|adult videos?)\b|порн|секс видео/i.test(text);
  } catch { return false; }
}

const STOP_WORDS = new Set(('the and for with from about what when where which this that how can you please find search internet online official latest news new release date dates schedule banners characters patch notes version update of in on to a an is are vs ' +
  'найди найти интернете пожалуйста привет что как когда где для про это мне или все версии версия баннеры персонажи новости дата выхода').split(' '));
function keywords(value: string): string[] {
  return [...new Set((value.toLowerCase().match(/[\p{L}\d]+/gu) || []).filter(word => word.length >= 3 && !STOP_WORDS.has(word) && !/^\d+$/.test(word)))];
}
function containsWord(text: string, word: string): boolean {
  const stem = /[а-яё]/i.test(word) && word.length > 5 ? word.slice(0, -2) : word;
  return (text.toLowerCase().match(/[\p{L}\d]+/gu) || []).some(token => token.startsWith(stem));
}

export function relevantSources(sources: Source[], queries: string[], intent = queries[0] || ''): Source[] {
  const versions = searchVersions(intent);
  const years = intent.match(/\b(?:19|20)\d{2}\b/g) || [];
  const sameVersion = (candidate: string, requested: string) => candidate === requested || (requested.split('.').length === 2 && candidate.startsWith(requested + '.'));
  const anchors = ALIASES.filter(alias => alias.pattern.test(intent));
  const words = keywords([intent, ...queries].join(' '));
  const primaryWords=keywords(fallbackSearchQuery(intent));
  const linked=intent.match(/https?:\/\/[^\s<>"»]+/i)?.[0];
  let linkedPath='';
  if(linked){try{linkedPath=new URL(linked).pathname.replace(/\/+$/,'').split('/').filter(Boolean).at(-1)?.toLowerCase()||'';}catch{/* Invalid user URL cannot widen relevance. */}}
  return sources.filter(isSafeSource).map(source => {
    let decoded = source.url;
    try { decoded = decodeURI(source.url); } catch { /* Malformed escapes cannot crash retrieval. */ }
    const evidence = `${source.title} ${decoded.replace(/^https?:\/\//i, '')} ${source.snippet}`;
    if(linkedPath.length>=6&&!evidence.toLowerCase().includes(linkedPath))return null;
    const translatedEvidence=/[а-яё]/i.test(primaryWords.join(' '))&&!/[а-яё]/i.test(evidence)
      &&keywords(queries.join(' ')).filter(word=>containsWord(evidence,word)).length>=2;
    if(primaryWords.length>1&&primaryWords.filter(word=>containsWord(evidence,word)).length<Math.min(2,primaryWords.length)&&!translatedEvidence)return null;
    if (versions.some(version => !searchVersions(evidence).some(candidate => sameVersion(candidate, version)))) return null;
    if (years.some(year => !new RegExp(`\\b${year}\\b`).test(evidence))) return null;
    // A mention in a snippet cannot rescue a page explicitly documenting a different version.
    const titleVersions = searchVersions(source.title);
    if (versions.length && titleVersions.length && !versions.some(version => titleVersions.some(candidate => sameVersion(candidate, version)))) return null;
    const url = new URL(source.url);
    const documentationVersion = url.pathname.match(/^\/(\d+\.\d+(?:\.\d+)?)(?:\/|$)/)?.[1];
    if (versions.length && documentationVersion && !versions.some(version => sameVersion(documentationVersion, version))) return null;
    if (anchors.some(anchor => !anchor.variants.test(evidence))) return null;
    const matches = words.filter(word => containsWord(evidence, word)).length;
    if (!matches && !(anchors.length && versions.length)) return null;
    const titleMatches = words.filter(word => containsWord(source.title, word)).length;
    const official = /(^|\.)(python\.org|tauri\.app|minecraft\.net|hoyoverse\.com|hoyolab\.com|nasa\.gov|esa\.int|react\.dev|nodejs\.org|mozilla\.org)$/i.test(url.hostname);
    const score = matches + titleMatches * 2 + (official ? 5 : 0) + (titleVersions.some(v => versions.includes(v)) ? 3 : 0);
    return { source, score };
  }).filter((value): value is { source: Source; score: number } => value !== null)
    .sort((a, b) => b.score - a.score).filter((value,index,ranked)=>ranked.slice(0,index).filter(other=>new URL(other.source.url).hostname===new URL(value.source.url).hostname).length<2).slice(0, 8).map(value => value.source);
}
