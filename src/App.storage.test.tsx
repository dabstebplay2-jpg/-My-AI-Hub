// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { exists, readTextFile, writeTextFile, rename } from '@tauri-apps/plugin-fs';
import App from './App';

const listeners = vi.hoisted(() => new Map<string, (event: { payload: number }) => void>());
vi.mock('@tauri-apps/api/core', async original => ({ ...await original<object>(), invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, handler: (event: { payload: number }) => void) => {
    listeners.set(name, handler);
    return () => listeners.delete(name);
  },
}));
vi.mock('@tauri-apps/api/path', () => ({ appDataDir: async () => '/data', join: async (...parts: string[]) => parts.join('/') }));
vi.mock('@tauri-apps/plugin-fs', () => ({
  exists: vi.fn(), mkdir: vi.fn(), readTextFile: vi.fn(), rename: vi.fn(), writeTextFile: vi.fn(),
}));
vi.mock('./core/native', async original => ({ ...await original<object>(), isTauri: () => true }));
vi.mock('./components/WindowTitleBar', () => ({ WindowTitleBar: () => null }));
vi.mock('./components/ChatTerminalAccess', () => ({ ChatTerminalAccess: () => null }));
vi.mock('./components/useModelCatalog', () => ({ useModelCatalog: () => ({ catalogs: [], refresh: vi.fn() }) }));
vi.mock('./core/reasoning', async original => ({ ...await original<object>(), discoverReasoning: async () => null }));

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) });
  vi.mocked(exists).mockResolvedValue(true);
  vi.mocked(invoke).mockResolvedValue(null);
});
afterEach(() => { cleanup(); listeners.clear(); });

it('protects the original history during autosave and native exit after a read failure', async () => {
  vi.mocked(readTextFile).mockRejectedValue(new Error('Read failed'));
  render(<App/>);
  await screen.findByText('История не загружена');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)); });
  expect(writeTextFile).not.toHaveBeenCalled();
  await act(async () => { listeners.get('runtime-exit-requested')!({ payload: 5 }); });
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('runtime_exit_finished', { id: 5, error: null }));
  expect(writeTextFile).not.toHaveBeenCalled();
  expect(rename).not.toHaveBeenCalled();
});

it('permits writes again only after a successful reload of the actual workspace', async () => {
  vi.mocked(exists).mockRejectedValueOnce(new Error('Access denied'));
  vi.mocked(readTextFile).mockResolvedValue(JSON.stringify({ chats: { original: { title: 'Saved chat', messages: [] } } }));
  render(<App/>);
  fireEvent.click(await screen.findByRole('button', { name: 'Повторить загрузку' }));
  await screen.findByText('Saved chat');
  await act(async () => { listeners.get('runtime-exit-requested')!({ payload: 6 }); });
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('runtime_exit_finished', { id: 6, error: null }));
  expect(writeTextFile).toHaveBeenCalledWith('/data/workspace.pending.json', expect.stringContaining('Saved chat'));
  expect(rename).toHaveBeenCalledWith('/data/workspace.pending.json', '/data/workspace.json');
});

it('keeps damaged data recoverable and requires explicit confirmation before replacement', async () => {
  vi.mocked(readTextFile).mockResolvedValue('invalid json');
  render(<App/>);
  fireEvent.click(await screen.findByRole('button', { name: 'Создать новую историю' }));
  expect(writeTextFile).toHaveBeenCalledWith(expect.stringContaining('workspace-recovery-'), 'invalid json');
  expect(rename).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Заменить историю пустой' }));
  await waitFor(() => expect(rename).toHaveBeenCalledWith('/data/workspace.pending.json', '/data/workspace.json'));
});

it('shows a retry for an unavailable credential and recovers without remounting', async () => {
  vi.mocked(exists).mockResolvedValue(false);
  let failed = true;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (failed && command === 'credential_read' && JSON.parse((args as { connection: string }).connection)[1] === 'openai') throw new Error('Vault busy');
    return null;
  });
  render(<App/>);
  const retry = await screen.findByRole('button', { name: 'Повторить чтение ключей' });
  failed = false;
  fireEvent.click(retry);
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Повторить чтение ключей' })).toBeNull());
});
