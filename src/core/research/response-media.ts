import type {ResearchReport} from './types';
import {containsName} from '../entity-target';
import {responseAssets} from '../response-assets';
/** Conservative assembly for deterministic research answers, which bypass the
 * final LLM's asset instructions. Discovery alone is not identity confirmation. */
export function placeResearchMedia(answer:string,report:ResearchReport):string {
 const target=report.plan.task?.subject;
 if(!target||/!\[|asset:/.test(answer)||responseAssets([],report).some(a=>a.kind==='image'&&answer.includes(JSON.stringify(a.id)))||/без\s+(?:изображений|картинок)|не\s+добавляй.{0,20}(?:изображени|картин)/iu.test(report.plan.question))return answer;
 const image=report.images.find(image=>containsName(image.title+' '+(image.entity||''),target.aliases)&&report.sources.some(source=>source.url===image.sourceUrl&&source.readStatus==='read'&&source.entityMatch?.status==='matched'));
 if(!image)return answer;
 const asset=responseAssets([],report).find(a=>a.kind==='image'&&a.url===image.url);if(!asset)return answer;
 const boundary=answer.indexOf('\n\n');if(boundary<0)return answer;
 return answer.slice(0,boundary)+'\n\n![Иллюстрация из материала источника](asset:'+asset.id+')'+answer.slice(boundary);
}
