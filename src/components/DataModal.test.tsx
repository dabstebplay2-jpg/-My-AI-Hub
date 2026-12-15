// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DataModal } from './DataModal';
import { EMPTY_STATE, exportWorkspace, newChat } from '../core/workspace';
import { saveTextFile } from '../core/native';

vi.mock('../core/native', async importOriginal => ({ ...await importOriginal<object>(), isTauri: () => false, saveTextFile: vi.fn() }));
beforeEach(() => { vi.resetAllMocks(); vi.mocked(saveTextFile).mockResolvedValue(); });
afterEach(() => cleanup());

it('previews imported data and only merges it after the user confirms', async () => {
  const user = userEvent.setup(); const onImport = vi.fn();
  const original = { ...EMPTY_STATE, chats: { old: { ...newChat(), id: 'old', title: 'Original' } }, projects: {} };
  const json = exportWorkspace({ ...EMPTY_STATE, chats: { incoming: { ...newChat(), id: 'incoming', title: 'Imported' } }, projects: {} });
  const { container } = render(<DataModal state={original} onImport={onImport} onClose={vi.fn()}/>);
  const file = new File([json], 'backup.json', { type: 'application/json' });
  Object.defineProperty(file, 'text', { value: async () => json });
  await user.upload(container.querySelector<HTMLInputElement>('input[type="file"]')!, file);
  await screen.findByText('Добавить 1 чатов и 0 проектов?');
  expect(onImport).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Импортировать' }));
  expect(onImport).toHaveBeenCalledTimes(1);
  const merged = onImport.mock.calls[0][0]; expect(Object.values(merged.chats)).toHaveLength(2);
  expect(merged.chats.old).toBe(original.chats.old); expect(Object.keys(original.chats)).toHaveLength(1);
});

it('exports the workspace without reading API credentials from settings', async () => {
  const user = userEvent.setup();
  localStorage.setItem('ai-hub-settings-v20', JSON.stringify({ apiKeys: { polza: 'private-key' } }));
  render(<DataModal state={{ ...EMPTY_STATE, chats: {}, projects: {} }} onImport={vi.fn()} onClose={vi.fn()}/>);
  await user.click(screen.getByRole('button', { name: 'Экспортировать резервную копию' }));
  expect(saveTextFile).toHaveBeenCalledWith(expect.stringContaining('ai-hub-workspace'), expect.stringMatching(/^ai-hub-backup-/));
  expect(vi.mocked(saveTextFile).mock.calls[0][0]).not.toContain('private-key');
});

it.each([true, false])('allows importing a memories-only backup or opting out for a mixed backup (only memories = %s)', async onlyMemories => {
  const user = userEvent.setup();
  const onImport = vi.fn();
  const memory = { id: 'm', text: 'Preference', updatedAt: 123, sourceChat: '' };
  const chats: typeof EMPTY_STATE.chats = onlyMemories ? {} : { imported: { ...newChat(), id: 'imported' } };
  const json = exportWorkspace({ ...EMPTY_STATE, chats, memories: [memory] });
  const { container } = render(<DataModal state={EMPTY_STATE} onImport={onImport} onClose={vi.fn()}/>);
  const file = new File([json], 'backup.json', { type: 'application/json' });
  Object.defineProperty(file, 'text', { value: async () => json });
  await user.upload(container.querySelector<HTMLInputElement>('input[type="file"]')!, file);
  const choice = await screen.findByRole('checkbox', { name: 'Добавить записи памяти (1)' });
  const submit = screen.getByRole('button', { name: 'Импортировать' }) as HTMLButtonElement;
  expect(submit.disabled).toBe(onlyMemories);
  if (onlyMemories) await user.click(choice);
  await user.click(submit);
  expect(onImport).toHaveBeenCalledOnce();
  const result = onImport.mock.calls[0][0];
  expect(result.memories || []).toHaveLength(onlyMemories ? 1 : 0);
  expect(Object.keys(result.chats)).toHaveLength(onlyMemories ? 0 : 1);
});
