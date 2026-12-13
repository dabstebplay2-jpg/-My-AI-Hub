import type {Source} from '../types';
import type {TaskIntent} from '../intent';
import type {TimeRange} from '../time-context';
import type {TargetMatch} from '../entity-target';
export type ResearchMode='fast'|'smart'|'deep';
export interface SearchOptions {sourceLimit:number;paidRequestLimit:number;includeImages:boolean;includeVideos:boolean}
export const MODE_LIMITS={fast:{queries:2,read:0,sources:5,rounds:1,requests:5,seconds:35},smart:{queries:5,read:6,sources:12,rounds:2,requests:12,seconds:90},deep:{queries:8,read:30,sources:35,rounds:3,requests:28,seconds:180}} as const;
export interface SearchPlan {question:string;intent:string;entities:string[];queries:string[];subquestions:string[];asOf?:string;freshnessDays?:number;requestedCount?:number;kind:'ranking'|'comparison'|'facts'|'news'|'guide';images:boolean;videos:boolean;ranking?:'popularity'|'rating'|'editorial';languages:string[];mediaEntities?:string[];task?:TaskIntent;timeRange?:TimeRange;aliases?:Record<string,string[]>;queryIntents?:Record<string,string>;sourceTypes?:string[]}
export interface SourceDates {updatedAt?:string;eventDate?:string;collection?:boolean;dateSource?:'article-metadata'|'article-time'|'provider'|'unknown';dateConfidence?:'high'|'medium'|'low'|'unknown'}
export interface WebDocument extends SourceDates {url:string;requestedUrl?:string;title:string;text:string;headings:string[];sections?:{title:string;text:string}[];author?:string;publishedAt?:string;retrievedAt:string;tables:string[];next?:string;pages:number;status:'read'|'unavailable';error?:string;image?:string;videos?:{url:string;title:string}[];articleLinks?:{url:string;title:string}[]}
export interface ResearchSource extends Source,SourceDates {id:number;provider?:string;publishedAt?:string;retrievedAt:string;score:number;quality:'primary'|'secondary'|'unknown';readStatus?:'read'|'snippet'|'unavailable';author?:string;dateStatus?:'matching'|'older'|'unknown';entityMatch?:TargetMatch}
export interface MediaItem {id:string;kind:'image'|'video';title:string;url:string;sourceUrl:string;thumbnail?:string;author?:string;license?:string;publishedAt?:string;duration?:string;provider:string;official?:boolean;entity?:string}
export interface Evidence {id:string;sourceId:number;text:string;url:string;kind:'excerpt'|'table'|'list';numbers:string[]}
export interface ResearchClaim {id:string;subject:string;aspect:string;statement:string;evidenceIds:string[];sourceIds:number[];status:'confirmed'|'partial'|'conflicting'|'unverified';polarity?:'supported'|'unsupported'|'unknown'}
export interface ProviderState {provider:string;status:'available'|'partial'|'unavailable'|'rate_limited'|'empty'|'timeout'|'network_error'|'not_configured';message?:string}
export interface ResearchStep {id:string;phase:'planning'|'searching'|'reading'|'checking'|'answering';text:string;completed:number;total?:number;time:string}
export interface SubjectPresentation {version:1;validationVersion?:2;unavailable?:boolean;failureScope?:string;subject:string;cells:{url:string;text:string;translation:string}[]}
export interface AnswerGeneration {status:'generating'|'complete'|'partial'|'error'|'insufficient';retryable:boolean;attempts:number;error?:string;attemptErrors?:string[];generatedAt?:string;providerId?:string;modelId?:string}
export interface ResearchReport {id:string;mode:ResearchMode;plan:SearchPlan;sources:ResearchSource[];documents:WebDocument[];evidence:Evidence[];claims?:ResearchClaim[];answerGeneration?:AnswerGeneration;presentation?:SubjectPresentation;images:MediaItem[];videos:MediaItem[];gaps:string[];conflicts:{left:string;right:string;sourceIds:number[]}[];providers:ProviderState[];steps:ResearchStep[];status:'complete'|'partial'|'unavailable'|'cancelled';startedAt:string;finishedAt?:string;requests:number;paidRequests:number;attempts?:number;fromCache?:boolean}
export const defaultSearchOptions:SearchOptions={sourceLimit:12,paidRequestLimit:2,includeImages:true,includeVideos:true};
export function modeValue(value:unknown):ResearchMode{return value==='fast'||value==='deep'?value:'smart';}
