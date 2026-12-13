import {expect,it} from 'vitest';
import {parseSourceTable,sourceTableMarkdown,subjectDefinition} from './response-table';
import {containsName} from '../entity-target';
import {responsePolicy} from '../response-policy';
import {analyzeIntent} from '../intent';
it('preserves complete row values and numerical conditions in real extracted tables',()=>{const t=parseSourceTable('Предмет | Условия\nАльфа | 24–40%, только при 2 эффектах\nБета | 3 хода')!;expect(t.rows[0][1]).toBe('24–40%, только при 2 эффектах');expect(sourceTableMarkdown(t)).toContain('--- | ---');expect(parseSourceTable('A | B\n1 | 2 | 3')).toBeNull();});
it('finds a genuine definition rather than a paragraph merely mentioning the subject',()=>{const value='Улучшение — усиливает урон героини Example на 30%.\n\nВ игре Example является персонажем поддержки.\n\nOther is a character; Example appears in a comparison.';expect(subjectDefinition(value,['Example'],containsName)).toBe('В игре Example является персонажем поддержки.');expect(subjectDefinition('Улучшение — усиливает урон героини Example на 30%.',['Example'],containsName)).toBeUndefined();});
it('recognizes concise requests without treating a temporary effect as a length preference',()=>{expect(responsePolicy(analyzeIntent('Найди краткий гайд по продукту Example')).depth).toBe('brief');expect(responsePolicy(analyzeIntent('Расскажи о кратковременном эффекте')).depth).not.toBe('brief');});
it('does not promote an opinion mentioning a character later in the paragraph into a definition',()=>{expect(subjectDefinition('Не всегда очевидно, когда Example получает заряд. Понятно, что Example — платформа для продажи сопутствующих персонажей.',['Example'],containsName)).toBeUndefined();});
