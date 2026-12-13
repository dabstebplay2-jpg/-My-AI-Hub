import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// The native HTTP plugin uses URLPattern. A missing wildcard port would reject both local services.
it.skipIf(typeof (globalThis as unknown as { URLPattern?: unknown }).URLPattern !== 'function')('allows local API ports in the native HTTP scope', () => {
  const capability = JSON.parse(readFileSync('src-tauri/capabilities/default.json', 'utf8'));
  const http = capability.permissions.find((permission: { identifier?: string }) => permission.identifier === 'http:default');
  const Pattern = (globalThis as unknown as { URLPattern: new (pattern: string) => { test: (url: string) => boolean } }).URLPattern;
  const patterns = http.allow.map((entry: { url: string }) => new Pattern(entry.url));
  for (const url of ['http://localhost:6080/search?q=test', 'http://localhost:11434/v1/chat/completions', 'http://127.0.0.1:6080/search', 'https://api.openai.com/v1/chat/completions']) {
    expect(patterns.some((pattern: { test: (url: string) => boolean }) => pattern.test(url))).toBe(true);
  }
});

it('separates unrestricted reads from confined workspace writes', () => {
  const {permissions} = JSON.parse(readFileSync('src-tauri/capabilities/default.json', 'utf8'));
  const ids = permissions.map((permission: string | {identifier: string}) => typeof permission === 'string' ? permission : permission.identifier);
  for (const grant of ['core:default','core:event:allow-emit','fs:scope','fs:allow-open','fs:allow-write']) {
    expect(ids).not.toContain(grant);
  }
  expect(ids).toContain('fs:deny-default');
  expect(ids).toContain('dialog:allow-save');
  expect(ids).toContain('core:window:allow-internal-toggle-maximize');
  expect(permissions).toContain('fs:allow-write-file');
  expect(permissions.find((permission: {identifier?: string}) => permission.identifier === 'fs:allow-read-file').allow).toEqual([{path:'**'}]);
  expect(permissions.find((permission: {identifier?: string}) => permission.identifier === 'fs:allow-rename').allow).toEqual([
    {path:'$APPDATA/workspace.pending.json'},{path:'$APPDATA/workspace.json'},
  ]);
  const staticWriteScopes = permissions.filter((permission: {identifier?: string}) => ['fs:allow-mkdir','fs:allow-rename','fs:allow-write-text-file'].includes(permission.identifier ?? ''));
  expect(staticWriteScopes).toHaveLength(3);
  expect(staticWriteScopes.every((permission: {allow: {path: string}[]}) => permission.allow.every(entry => entry.path === '$APPDATA' || entry.path.startsWith('$APPDATA/')))).toBe(true);
});

it('limits WebView connections to IPC and permits the dev server socket only in development', () => {
  const {app,plugins} = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));
  const csp = app.security.csp.match(/connect-src ([^;]+)/)[1];
  expect(csp.split(' ')).toEqual(["'self'",'ipc:','http://ipc.localhost']);
  const devCsp = app.security.devCsp.match(/connect-src ([^;]+)/)[1];
  expect(devCsp.split(' ')).toEqual([...csp.split(' '),'ws://localhost:5173','ws://127.0.0.1:5173']);
  const open = new RegExp(plugins.shell.open);
  expect(open.test('https://[::1]:8080/path?q=mail@example.test')).toBe(true);
  for (const value of ['file:///notes.txt','https://user:example@example.test/','https://example.test/a b','https://example.test/\\nested']) {
    expect(open.test(value)).toBe(false);
  }
});
