// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { DEFAULT_SETTINGS } from './types';
import { readSettings, restoreCredentials, saveSettings } from './settings-vault';

vi.mock('./native', () => ({ isTauri: () => true }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const STORAGE_KEY = 'test-settings';
const openai = expect.objectContaining({ connection: expect.stringContaining('["model","openai",') });
beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === 'credential_read') {
      const connection = (args as { connection: string }).connection;
      const provider = JSON.parse(connection)[1];
      if (provider === 'openai') throw new Error('Temporary error');
      if (provider === 'polza') return 'existing-key';
    }
    return null;
  });
});

it('keeps preferences and healthy connections working without touching unread keys', async () => {
  const vault = await restoreCredentials(DEFAULT_SETTINGS);
  const loaded = vault.merge(DEFAULT_SETTINGS);
  expect(vault.failed.size).toBe(1);
  expect(loaded.apiKeys.polza).toBe('existing-key');
  const changed = { ...loaded, theme: 'dark' as const, apiKeys: { ...loaded.apiKeys, polza: 'changed-key' } };
  await saveSettings(STORAGE_KEY, changed, vault);
  expect(readSettings(STORAGE_KEY).theme).toBe('dark');
  expect(localStorage.getItem(STORAGE_KEY)).not.toContain('changed-key');
  expect(invoke).not.toHaveBeenCalledWith('credential_write', openai);
  expect(invoke).toHaveBeenCalledWith('credential_write', expect.objectContaining({ key: 'changed-key' }));

  vi.mocked(invoke).mockReset().mockResolvedValue('recovered-key');
  const retry = await restoreCredentials(changed, vault);
  const restored = retry.merge(changed);
  expect(retry.failed.size).toBe(0);
  expect(restored.apiKeys).toMatchObject({ openai: 'recovered-key', polza: 'changed-key' });
  await saveSettings(STORAGE_KEY, restored, retry);
  expect(invoke).toHaveBeenCalledExactlyOnceWith('credential_read', openai);
});

it('retains a failed legacy migration without copying credentials into preferences', async () => {
  const legacy = { ...DEFAULT_SETTINGS, apiKeys: { openai: 'legacy-key' } };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(legacy));
  const vault = await restoreCredentials(legacy);
  const settings = { ...vault.merge(legacy), reduceMotion: true };
  await saveSettings(STORAGE_KEY, settings, vault);
  expect(localStorage.getItem(STORAGE_KEY)).toEqual(JSON.stringify(legacy));
  expect(localStorage.getItem(STORAGE_KEY + '.preferences')).not.toContain('legacy-key');
  expect(readSettings(STORAGE_KEY)).toMatchObject({ reduceMotion: true, apiKeys: { openai: 'legacy-key' } });
  vi.mocked(invoke).mockResolvedValue(null);
  const retry = await restoreCredentials(settings, vault);
  expect(invoke).toHaveBeenCalledWith('credential_write', expect.objectContaining({ key: 'legacy-key' }));
  await saveSettings(STORAGE_KEY, retry.merge(settings), retry);
  expect(localStorage.getItem(STORAGE_KEY)).not.toContain('legacy-key');
  expect(localStorage.getItem(STORAGE_KEY + '.preferences')).toBeNull();
  expect(readSettings(STORAGE_KEY).reduceMotion).toBe(true);
});

it('keeps edits made during recovery and only writes them after the slot is readable', async () => {
  const vault = await restoreCredentials(DEFAULT_SETTINGS);
  const changed = vault.merge(DEFAULT_SETTINGS);
  changed.apiKeys.openai = 'changed-key';
  await saveSettings(STORAGE_KEY, changed, vault);
  expect(invoke).not.toHaveBeenCalledWith('credential_write', openai);
  vi.mocked(invoke).mockResolvedValue('previous-key');
  const retry = await restoreCredentials(changed, vault);
  const merged = retry.merge(changed);
  expect(merged.apiKeys.openai).toBe('changed-key');
  await saveSettings(STORAGE_KEY, merged, retry);
  expect(invoke).toHaveBeenCalledWith('credential_write', expect.objectContaining({ key: 'changed-key' }));
});

it('commits non-secret preferences even if the vault rejects a write', async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  const vault = await restoreCredentials(DEFAULT_SETTINGS);
  vi.mocked(invoke).mockRejectedValue(new Error('Write failed'));
  const settings = { ...DEFAULT_SETTINGS, apiKeys: { openai: 'changed-key' }, reduceMotion: true };
  await expect(saveSettings(STORAGE_KEY, settings, vault)).rejects.toThrow('Write failed');
  expect(readSettings(STORAGE_KEY).reduceMotion).toBe(true);
  expect(localStorage.getItem(STORAGE_KEY)).not.toContain('changed-key');
});
