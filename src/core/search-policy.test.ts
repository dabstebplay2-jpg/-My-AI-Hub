import { describe, expect, it } from 'vitest';
import { cleanSearchIntent, fallbackSearchQuery, isSafeSource, relevantSources } from './search-policy';

describe('search intent and evidence', () => {
  it('removes greetings and search wrappers without losing the subject', () => {
    expect(cleanSearchIntent('Привет! Пожалуйста, найди в интернете баннеры геншена 7.2')).toBe('баннеры геншена 7.2');
    for (const text of ['привет', 'Привет!', 'Здравствуйте!', 'hi', 'hello, please', 'Найди в интернете']) expect(cleanSearchIntent(text)).toBe('');
    expect(fallbackSearchQuery('Привет, баннеры геншена 7.2')).toBe('banners Genshin Impact 7.2');
  });
  it('requires the exact version and the requested game, not a nearby patch or product', () => {
    const sources = ['Genshin Impact 5.0 banners', 'Genshin Impact 6.5 banners', 'Genshin Impact 17.2 banners', 'Honkai 7.2 banners', 'Genshin Impact 7.2 banners']
      .map((title, i) => ({ title, url: `https://example.com/${i}`, snippet: '' }));
    expect(relevantSources(sources, ['Genshin Impact 7.2 banners'], 'баннеры геншена 7.2').map(s => s.title)).toEqual(['Genshin Impact 7.2 banners']);
  });
  it('rejects adult and unrelated sources', () => {
    expect(isSafeSource({ title: 'test', url: 'https://bokep.example.com', snippet: '' })).toBe(false);
    expect(isSafeSource({ title: 'test', url: 'https://example.com/porn/video', snippet: '' })).toBe(false);
    expect(isSafeSource({ title: 'University', url: 'https://www.sussex.ac.uk', snippet: '' })).toBe(true);
    expect(relevantSources([{ title: 'Random forum', url: 'https://example.com', snippet: 'weather' }], ['Tauri HTTP client'])).toEqual([]);
  });
  it('does not crash on malformed URL escape sequences', () => {
    expect(() => relevantSources([{ title: 'Tauri', url: 'https://example.com/?q=%zz', snippet: '' }], ['Tauri'])).not.toThrow();
  });
  it('rejects newer documentation mentioning the requested version only in its snippet', () => {
    const sources = [
      { title: 'Python support for free threading — Python 3.15.2 documentation', url: 'https://docs.python.org/3.15/howto/free-threading.html', snippet: 'Starting with Python 3.13' },
      { title: 'Free threading guide', url: 'https://docs.python.org/3.14/howto/free-threading.html', snippet: 'Python 3.13 introduced free threading' },
      { title: 'Python 3.13 free threading', url: 'https://docs.python.org/3.13/howto/free-threading.html', snippet: '' },
    ];
    expect(relevantSources(sources, ['Python 3.13 free threading']).map(s => s.url)).toEqual(['https://docs.python.org/3.13/howto/free-threading.html']);
  });
  it('allows maintenance patches within the requested minor branch and keeps specified years', () => {
    const source = { title: 'Python 3.13.18 free threading', url: 'https://docs.python.org/3.13/howto/free-threading.html', snippet: '' };
    expect(relevantSources([source], ['Python 3.13 free threading'])).toEqual([source]);
    expect(relevantSources([{ title: 'James Webb telescope discoveries', url: 'https://example.com/2020', snippet: '' }], ['James Webb discoveries 2026'])).toEqual([]);
  });
});

it('keeps URL search results on the requested project rather than similarly named repositories',()=>{
 const url='https://dabstebplay2-jpg.github.io/Nexus_mincraft_laucher/';
 const rows=[{url:'https://github.com/dabstebplay2-jpg/Nexus_mincraft_laucher',title:'Nexus_mincraft_laucher project',snippet:url},{url:'https://github.com/other/NexusLauncher',title:'Nexus Minecraft launcher',snippet:'An unrelated launcher'}];
 expect(relevantSources(rows,[url],url)).toHaveLength(1);
});
it('limits search results to eight with at most two pages per host',()=>{
 const rows=Array.from({length:40},(_,i)=>({url:`https://host${Math.floor(i/4)}.example.com/${i}`,title:'Tauri HTTP documentation',snippet:'Tauri HTTP plugin'}));
 const result=relevantSources(rows,['Tauri HTTP'],'Tauri HTTP');expect(result).toHaveLength(8);
 for(const source of result)expect(result.filter(other=>new URL(other.url).hostname===new URL(source.url).hostname).length).toBeLessThanOrEqual(2);
});

it('retains relevant translated evidence without relaxing an explicit URL project constraint',()=>{
 const source={url:'https://example.org/orion',title:'Orion Nebula telescope images',snippet:'Telescope images of the Orion Nebula'};
 expect(relevantSources([source],['Orion Nebula telescope images'],'снимки туманности Ориона')).toHaveLength(1);
 expect(relevantSources([source],['Orion Nebula telescope images'],'https://example.org/unrelated-project')).toHaveLength(0);
});
