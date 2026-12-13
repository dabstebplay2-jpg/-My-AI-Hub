import {expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
it('keeps layout fragments for every chat message, including those outside the viewport',()=>{
  // Native A/B repro: auto aborts AXBlockFlowData in WebView2 157 on the
  // restored chat; visible survives the same accessibility traversal/scroll.
  const css=readFileSync(new URL('../design-system.css',import.meta.url),'utf8');
  const rule=css.match(/\.message-row\s*\{([^}]+)\}/)?.[1];
  expect(rule).toMatch(/content-visibility\s*:\s*visible/);
  expect(css).not.toMatch(/content-visibility\s*:\s*auto/);
  expect(rule).not.toContain('contain-intrinsic-size');
});
