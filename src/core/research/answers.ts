import type {StreamParams} from '../providers/openai-compatible';
import type {ResearchReport} from './types';
import {groundedCatalogAnswer} from './catalog';
import {groundedComparisonAnswer} from './comparison';
import {groundedFactsAnswer} from './facts';
import {compactSubjectFallback,groundedSubjectAnswer} from './subject-answer';
import {placeResearchMedia} from './response-media';
export async function groundedResearchAnswer(report:ResearchReport,model?:Omit<StreamParams,'messages'>,options:Parameters<typeof groundedSubjectAnswer>[2]={}):Promise<string|null>{const answer=await groundedSubjectAnswer(report,model,options)??await groundedCatalogAnswer(report,model)??await groundedComparisonAnswer(report,model)??groundedFactsAnswer(report);return answer?placeResearchMedia(answer,report):answer;}
export async function groundedResearchFallback(report:ResearchReport):Promise<string|null>{const answer=report.plan.task?.subject?compactSubjectFallback(report):await groundedCatalogAnswer(report)??await groundedComparisonAnswer(report)??groundedFactsAnswer(report);return answer?placeResearchMedia(answer,report):answer;}
