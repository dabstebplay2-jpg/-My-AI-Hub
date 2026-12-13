import { describe, expect, it, vi } from 'vitest';
import { applicableRules, codingContext, commandPresets, emptyCodingSession, expandCodingCommand, matchesGlob, normalizeCodingSession, parseEditProposal, proposeEdits, proposePlan, reviewCode, ruleMetadata, safeCodePath, type CodeRule } from './coding';
import { streamChat } from './providers/openai-compatible';
import { parseWorkspace, EMPTY_STATE, newProject } from './workspace';
vi.mock('./providers/openai-compatible', async original => ({ ...await original<object>(), streamChat: vi.fn() }));
const file = { path: 'src/a.ts', before: 'old', content: 'old' };
const model = { endpoint: 'https://example.test/chat', model: 'test' };

describe('coding proposals and context', () => {
  it('uses trusted disk baseline and ignores model supplied before values', () => {
    expect(parseEditProposal('```json\n{"files":[{"path":"src/a.ts","before":"lie","content":"new"}]}\n```', [file])).toEqual([{ path: file.path, before: 'old', after: 'new' }]);
  });
  it.each(['../outside.txt', 'C:/outside.txt', '/outside', 'src/b.ts', 'src/../a.ts'])('rejects paths outside the selected context: %s', path => {
    expect(() => parseEditProposal(JSON.stringify({ files: [{ path, content: 'bad' }] }), [file])).toThrow();
  });
  it('rejects duplicate paths, binary data and tool call objects', () => {
    expect(() => parseEditProposal(JSON.stringify({ files: [{ path: file.path, content: 'x' }, { path: file.path, content: 'y' }] }), [file])).toThrow();
    expect(() => parseEditProposal(JSON.stringify({ files: [{ path: file.path, content: '\0binary' }] }), [file])).toThrow();
    expect(() => parseEditProposal('{"tool":"execute","command":"bad"}', [file])).toThrow();
  });
  it('preserves new file baselines and filters unchanged files', () => {
    expect(parseEditProposal('{"files":[{"path":"new.ts","content":"new"}]}', [{ path: 'new.ts', before: null, content: '' }])[0].before).toBeNull();
    expect(parseEditProposal('{"files":[{"path":"src/a.ts","content":"old"}]}', [file])).toEqual([]);
  });
  it('limits context instead of silently truncating source files', () => {
    expect(() => codingContext([{ ...file, content: 'x'.repeat(150_001) }], [], [])).toThrow(/150 000/);
    expect(() => codingContext(Array(9).fill(file), [], [])).toThrow();
  });
  it('accepts only safe npm script names for presets', () => {
    expect(commandPresets(JSON.stringify({ scripts: { test: 'vitest', 'lint:fix': 'eslint', 'test;evil': 'bad', postinstall: 'bad', build: 'vite' } })).map(item => item.command)).toEqual(['npm run test', 'npm run lint:fix', 'npm run build']);
  });
  it('expands only known slash commands as plain prompts', () => {
    expect(expandCodingCommand('/review мой код')).toContain('Проведи ревью кода');
    expect(expandCodingCommand('/review мой код')).toContain('мой код');
    expect(expandCodingCommand('/execute rm')).toBe('/execute rm');
    expect(safeCodePath('src\\a.ts')).toBe('src/a.ts'); expect(safeCodePath('../a')).toBeNull();
  });
  it('loads scope specific instructions and explicitly selected skills', () => {
    const rules: CodeRule[] = [
      { path: 'AGENTS.md', scope: '', kind: 'instruction', content: 'root' },
      { path: 'src/CLAUDE.md', scope: 'src', kind: 'instruction', content: 'source' },
      { path: 'other/AGENTS.md', scope: 'other', kind: 'instruction', content: 'other secret' },
      { path: '.cursor/rules/ts.mdc', scope: '', kind: 'cursor', content: '---\nglobs: "**/*.ts"\nalwaysApply: false\n---\nTypeScript' },
      { path: '.claude/skills/quality/SKILL.md', scope: '', kind: 'skill', content: '---\nname: quality\ndescription: >\n  Review changes carefully\n---\nRun no scripts automatically' },
    ];
    expect(applicableRules(rules, [file.path], []).map(rule => rule.path)).toEqual(rules.slice(0, 2).concat(rules[3]).map(rule => rule.path));
    const context = codingContext([file], rules, [rules[4].path]);
    expect(context).toContain('Run no scripts'); expect(context).not.toContain('other secret');
    expect(ruleMetadata(rules[4]).description.trim()).toBe('Review changes carefully');
  });
  it('matches recursive globs at the repository root and in nested folders', () => {
    expect(matchesGlob('a.ts', '**/*.ts')).toBe(true); expect(matchesGlob('src/nested/a.ts', '**/*.ts')).toBe(true);
    expect(matchesGlob('src/nested/a.ts', 'src/*.ts')).toBe(false); expect(matchesGlob('src/a.ts', 'src/?.ts')).toBe(true);
    expect(matchesGlob('src/aXts', '**/*.ts')).toBe(false);
  });
  it('roundtrips plans and pending edits in workspace backups without trusting unknown fields', () => {
    const project = { ...newProject(), directory: 'C:\\fixture', coding: { ...emptyCodingSession('C:\\fixture'), pending: [{ path: file.path, before: 'old', after: 'new' }] } };
    const state = parseWorkspace(JSON.parse(JSON.stringify({ ...EMPTY_STATE, projects: { [project.id]: project } })));
    expect(state.projects[project.id].coding?.pending).toEqual(project.coding.pending);
    expect(normalizeCodingSession({ ...project.coding, pending: [{ path: '../escape', before: null, after: 'x' }], dangerous: 'ignored' }).pending).toEqual([]);
  });
  it('model helpers return data without an execution tool surface', async () => {
    vi.mocked(streamChat).mockImplementation(async function* () { yield { type: 'content', text: '{"files":[{"path":"src/a.ts","content":"new"}]}' }; });
    expect(await proposeEdits(model, 'fix', [file], [], [])).toEqual([{ path: file.path, before: 'old', after: 'new' }]);
    const params = vi.mocked(streamChat).mock.calls.at(-1)![0];
    expect(params).not.toHaveProperty('tools'); expect(params.messages[0].content).toContain('ручного просмотра');
    vi.mocked(streamChat).mockImplementation(async function* () { yield { type: 'content', text: '{"tasks":["Inspect","Test"]}' }; });
    expect((await proposePlan(model, 'fix', [file], [], [])).map(task => task.done)).toEqual([false, false]);
    vi.mocked(streamChat).mockImplementation(async function* () { yield { type: 'content', text: 'No findings; tests were not run.' }; });
    expect(await reviewCode(model, 'review', [file], [], [])).toContain('not run');
  });
});
