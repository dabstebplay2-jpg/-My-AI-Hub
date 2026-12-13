import {beforeEach, expect, it, vi} from 'vitest';
import {rename, writeTextFile} from '@tauri-apps/plugin-fs';
import {flushWorkspace, writeWorkspace} from './storage';
import type {AppState} from './types';

vi.mock('./native', () => ({isTauri: () => true}));
vi.mock('@tauri-apps/api/path', () => ({appDataDir: async () => '/profile', join: async (...parts: string[]) => parts.join('/')}));
vi.mock('@tauri-apps/plugin-fs', () => ({mkdir: vi.fn(), rename: vi.fn(), writeTextFile: vi.fn()}));

const state = (model: string): AppState => ({providerId: 'ollama', model, chats: {}, activeChatId: null, activeProjectId: null, projects: {}});

beforeEach(() => { vi.resetAllMocks(); });

it('waits for the write already in progress before committing the exit snapshot', async () => {
  let release!: () => void;
  const firstRename = new Promise<void>(resolve => { release = resolve; });
  vi.mocked(rename).mockImplementationOnce(() => firstRename);
  const early = writeWorkspace(state('before-exit'));
  await vi.waitFor(() => expect(rename).toHaveBeenCalledTimes(1));
  const exit = flushWorkspace(state('last-answer'));
  let drained = false;
  const queue = flushWorkspace().then(() => { drained = true; });
  expect(writeTextFile).toHaveBeenCalledTimes(1);
  expect(drained).toBe(false);
  release();
  await Promise.all([early, exit, queue]);
  expect(vi.mocked(writeTextFile).mock.calls.map(([, json]) => JSON.parse(json).model)).toEqual(['before-exit', 'last-answer']);
  expect(rename).toHaveBeenCalledTimes(2);
});

it('retries the latest snapshot after an earlier failure and reports a failed final save', async () => {
  vi.mocked(rename).mockRejectedValueOnce(new Error('earlier write failed'));
  await expect(writeWorkspace(state('before-exit'))).rejects.toThrow('earlier write failed');
  await expect(flushWorkspace(state('last-answer'))).resolves.toBeUndefined();
  vi.mocked(rename).mockRejectedValueOnce(new Error('final write failed'));
  await expect(flushWorkspace(state('last-answer'))).rejects.toThrow('final write failed');
});
