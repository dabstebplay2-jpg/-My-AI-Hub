import { describe, expect, it } from 'vitest';
import { chatArtifacts, htmlPreview } from './artifacts';
import { newChat } from './workspace';

describe('artifacts', () => {
  it('extracts several fenced blocks with stable distinct IDs and safe filenames', () => {
    const chat = newChat();
    chat.messages = [{ role: 'assistant', content: '```html index.html\n<h1>Hello</h1>\n```\n\n```ts script.ts\nconst x = 1;\n```' }];
    const artifacts = chatArtifacts(chat);
    expect(artifacts.map(artifact => artifact.id)).toEqual(['0:code:1', '0:code:2', '0:text']);
    expect(artifacts[0].name).toBe('index.html'); expect(artifacts[1].content).toBe('const x = 1;');
  });
  it('keeps edits separate from the original message and allows restoring the original', () => {
    const chat = newChat(); chat.messages = [{ role: 'assistant', content: 'Original answer' }];
    chat.artifactEdits['0:text'] = 'Edited answer';
    expect(chatArtifacts(chat)[0].content).toBe('Edited answer'); expect(chat.messages[0].content).toBe('Original answer');
    delete chat.artifactEdits['0:text']; expect(chatArtifacts(chat)[0].content).toBe('Original answer');
  });
  it('puts restrictive CSP before untrusted HTML', () => {
    const html = htmlPreview('<script>fetch("https://example.com")</script><h1>Layout</h1>');
    expect(html).not.toContain('<script>');expect(html).toContain('<h1>Layout</h1>');
    expect(html).toContain("connect-src 'none'"); expect(html).toContain("script-src 'none'");
  });
  it('removes iframe navigation, refresh, handlers and SVG links even inside noscript',()=>{
    const html=htmlPreview('<noscript><meta http-equiv="refresh" content="0;url=https://leak.test"></noscript><iframe src="https://leak.test"></iframe><a href="https://leak.test" ping="https://leak.test" onclick="alert(1)">Link</a><svg><a xlink:href="https://leak.test"><text>SVG</text></a><set attributeName="href" to="https://leak.test"/><use href="#local"></use></svg><a href="#section">Local</a>');
    expect(html).not.toContain('leak.test');expect(html).not.toContain('onclick');expect(html).not.toContain('href="#section"');expect(html).toContain('href="#local"');expect(html).toContain('SVG');
  });
});
