import {syntheticComparisonReport} from '../fixtures/research-replay';
import {readPrivateFixture} from '../fixtures/private-live-input';
import {mkdirSync,writeFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {groundedResearchAnswer} from './answers';
import type {ResearchReport} from './types';
import {subjectCells} from './subject-answer';
it.skipIf(process.env.DABSTEB_RESPONSE_REPLAY!=='1')('reassembles the actual GUI research without paid calls or replacing its evidence',async()=>{
 const report=JSON.parse(readPrivateFixture('response-engine-20261114/research-before.json').replace(/^\uFEFF/,'')) as ResearchReport;
 mkdirSync('artifacts/response-engine-20261114',{recursive:true});
 const before=JSON.stringify(report);const answer=await groundedResearchAnswer(report);
 writeFileSync('artifacts/response-engine-20261114/research-after.md',answer||'');
 const identity=subjectCells(report).find(c=>c.aspect==='Идентификация');expect(identity?.text).toMatch(/Acheron is|Ахерон является/);expect(answer).toBeTruthy();expect(answer).toContain('```dabsteb-response');
 expect(answer!.split('### Идентификация')[1].split('###')[0]).not.toContain('Ядро грома');expect(JSON.stringify(report)).toBe(before);
 writeFileSync('artifacts/response-engine-20261114/research-after.md',answer!);
});

it('replays a synthetic archive without changing its evidence or retrieving a new source',async()=>{
 const report=syntheticComparisonReport();
 const before=JSON.stringify(report);
 const answer=await groundedResearchAnswer(report);
 expect(answer).toBeTruthy();
 expect(answer).toContain('https://lmstudio.fixture.example/api');
 expect(JSON.stringify(report)).toBe(before);
 expect(report.requests).toBe(0);
});
