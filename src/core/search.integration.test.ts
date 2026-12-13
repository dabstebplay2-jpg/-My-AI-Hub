import { expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { webSearch } from './tools';
import { DEFAULT_SETTINGS } from './types';
import { isSafeSource, relevantSources } from './search-policy';

// Opt in to a real local service; the regular test suite never requires Docker or internet access.
it.skipIf(!process.env.AI_HUB_SEARXNG_URL)('searches a running SearXNG with three parallel queries', async () => {
  const result = await webSearch(['Tauri 2', 'Tauri filesystem plugin', 'Tauri HTTP plugin'], {
    ...DEFAULT_SETTINGS, searchProvider: 'searxng', apiKeys: { searxng: process.env.AI_HUB_SEARXNG_URL! },
  });
  expect(result.ok).toBe(true);
  expect(result.sources.length).toBeGreaterThan(0);
  expect(result.sources.length).toBeLessThanOrEqual(40);
  expect(new Set(result.sources.map(source => source.url)).size).toBe(result.sources.length);
  expect(result.text).not.toContain('[object Object]');
  for (const source of result.sources) expect(result.text).toContain(source.url);
}, 65_000);

const cases = [
  { name: 'Genshin 7.2', intent: 'баннеры геншена 7.2', queries: ['Genshin Impact 7.2 banners', 'Genshin Impact 7.2 banner schedule', 'Genshin Impact 7.2 release date characters'] },
  { name: 'Python 3.13', intent: 'Python 3.13 free threading', queries: ['Python 3.13 free threading documentation', 'Python 3.13 GIL optional threading', 'Python 3.13 free threaded limitations'] },
  { name: 'Minecraft 1.21', intent: 'Minecraft 1.21 update', queries: ['Minecraft 1.21 update features', 'Minecraft 1.21 release notes', 'Minecraft 1.21 Tricky Trials official'] },
  { name: 'Tauri HTTP', intent: 'Tauri HTTP client', queries: ['Tauri HTTP client plugin', 'Tauri reqwest HTTP CORS', 'Tauri HTTP plugin permissions'] },
  { name: 'Space news', intent: 'James Webb telescope discoveries 2026', queries: ['James Webb telescope discoveries 2026', 'NASA Webb science news 2026', 'ESA Webb observations 2026'] },
  { name: 'Russian recipe', intent: 'борщ рецепт', queries: ['борщ рецепт', 'борщ со свеклой приготовление', 'борщ классический рецепт ингредиенты'] },
  { name: 'No evidence for requested version', intent: 'Genshin Impact 999.987 banners', queries: ['Genshin Impact 999.987 banners', 'Genshin Impact 999.987 schedule', 'Genshin Impact 999.987 characters'], expectEmpty: true },
];

it.skipIf(!process.env.AI_HUB_SEARCH_MATRIX)('validates real retrieval on games, software, science and Russian-language requests', async () => {
  const report = [];
  for (const entry of cases) {
    const started = Date.now();
    const result = await webSearch(entry.queries, { ...DEFAULT_SETTINGS, apiKeys: { searxng: process.env.AI_HUB_SEARXNG_URL || 'http://127.0.0.1:6080' } }, undefined, entry.intent);
    report.push({ topic: entry.name, queries: entry.queries, expectEmpty: 'expectEmpty' in entry && entry.expectEmpty, ok: result.ok, elapsedMs: Date.now() - started, sources: result.sources, diagnostics: result.diagnostics || [], summary: result.text.split('\n')[0] });
    expect(result.sources.every(isSafeSource)).toBe(true);
    expect(relevantSources(result.sources, entry.queries, entry.intent)).toEqual(result.sources);
    expect(result.sources.length).toBeLessThanOrEqual(40);
    if (!result.ok) expect(result.sources).toEqual([]);
  }
  mkdirSync('artifacts', { recursive: true });
  writeFileSync('artifacts/search-validation.json', JSON.stringify({ checkedAt: new Date().toISOString(), report }, null, 2));
  // Persist the diagnostic evidence before asserting availability, so service failures remain reviewable.
  for (const result of report) expect(result.ok, `${result.topic}: ${result.summary}`).toBe(!result.expectEmpty);
}, 200_000);
