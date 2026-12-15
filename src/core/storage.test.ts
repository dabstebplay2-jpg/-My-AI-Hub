// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { exists, readTextFile, rename, writeTextFile } from '@tauri-apps/plugin-fs';
import { legacyWorkspace, readWorkspace, writeWorkspace } from './storage';
import { EMPTY_STATE, newChat } from './workspace';

vi.mock('./native', () => ({ isTauri: () => true, request: vi.fn() }));
vi.mock('@tauri-apps/api/path', () => ({ appDataDir: async () => '/app-data', join: async (...parts: string[]) => parts.join('/') }));
vi.mock('@tauri-apps/plugin-fs', () => ({ exists: vi.fn(), mkdir: vi.fn(), readTextFile: vi.fn(), rename: vi.fn(), writeTextFile: vi.fn() }));
beforeEach(() => { vi.resetAllMocks(); localStorage.clear(); });

describe('durable local storage', () => {
  it('uses the v20 history as migration source when no new workspace exists', () => {
    localStorage.setItem('ai-hub-vision-v20', JSON.stringify({ chats: { old: { title: 'Old', messages: [] } } }));
    expect(legacyWorkspace().chats.old.title).toBe('Old');
  });
  it('loads a native workspace and safely defaults missing fields', async () => {
    vi.mocked(exists).mockResolvedValue(true); vi.mocked(readTextFile).mockResolvedValue(JSON.stringify({ chats: { c: { title: 'Native', messages: [] } } }));
    expect((await readWorkspace())?.chats.c.title).toBe('Native');
  });
  it('keeps the damaged raw data recoverable before reporting an invalid native file', async () => {
    vi.mocked(exists).mockResolvedValue(true); vi.mocked(readTextFile).mockResolvedValue('damaged data');
    await expect(readWorkspace()).rejects.toThrow('Исходные данные сохранены');
    expect(writeTextFile).toHaveBeenCalledWith(expect.stringContaining('workspace-recovery-'), 'damaged data');
    expect(rename).not.toHaveBeenCalled();
  });
  it('writes to a temporary file and serializes consecutive replacements in order', async () => {
    const first = { ...EMPTY_STATE, chats: { c: { ...newChat(), id: 'c', title: 'First' } } };
    const second = { ...first, chats: { c: { ...first.chats.c, title: 'Second' } } };
    await Promise.all([writeWorkspace(first), writeWorkspace(second)]);
    expect(writeTextFile).toHaveBeenNthCalledWith(1, '/app-data/workspace.pending.json', expect.stringContaining('First'));
    expect(writeTextFile).toHaveBeenNthCalledWith(2, '/app-data/workspace.pending.json', expect.stringContaining('Second'));
    expect(rename).toHaveBeenNthCalledWith(2, '/app-data/workspace.pending.json', '/app-data/workspace.json');
    expect(vi.mocked(writeTextFile).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(rename).mock.invocationCallOrder[0]);
  });
});

it('distinguishes a missing browser workspace from a corrupted one', () => {
  expect(legacyWorkspace().chats).toEqual({});
  localStorage.setItem('ai-hub-workspace-v21', 'invalid');
  expect(() => legacyWorkspace()).toThrow();
  expect(localStorage.getItem('ai-hub-workspace-v21')).toBe('invalid');
});
