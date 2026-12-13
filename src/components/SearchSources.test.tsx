import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SearchSources } from './SearchSources';

describe('source cards', () => {
  it('renders invalid URLs without crashing or creating executable links', () => {
    const html = renderToStaticMarkup(createElement(SearchSources, { sources: [
      { title: 'invalid', url: 'not a URL', snippet: 'snippet' },
      { title: 'unsafe', url: 'javascript:alert(1)', snippet: 'snippet' },
      { title: 'valid', url: 'https://example.com', snippet: 'snippet' },
    ] }));
    expect(html).toContain('Источники · 1');
    expect(html).not.toContain('Некорректная ссылка');
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('href="not a URL');
    expect(html).toContain('href="https://example.com/"');
  });
  it('hides the section for empty, invalid or adult-only sources including old persisted results', () => {
    for (const sources of [[], [{ title: 'bad', url: 'invalid', snippet: '' }], [{ title: 'bad', url: 'https://porn.example.com', snippet: '' }]]) {
      expect(renderToStaticMarkup(createElement(SearchSources, { sources }))).toBe('');
    }
  });
});
