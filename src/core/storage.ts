import { appDataDir, join } from '@tauri-apps/api/path';
import { exists, mkdir, readTextFile, rename, writeTextFile } from '@tauri-apps/plugin-fs';
import { isTauri } from './native';
import { EMPTY_STATE, parseWorkspace } from './workspace';
import type { AppState } from './types';

const KEY = 'ai-hub-workspace-v21';
export function legacyWorkspace(): AppState {
  const raw = localStorage.getItem(KEY) ?? localStorage.getItem('ai-hub-vision-v20');
  if (raw === null) return { ...EMPTY_STATE, chats: {}, projects: {} };
  // An unreadable history must never be treated as an empty first run.
  return parseWorkspace(JSON.parse(raw));
}

export async function readWorkspace(): Promise<AppState | null> {
  if (!isTauri()) return null;
  const directory = await appDataDir();
  const path = await join(directory, 'workspace.json');
  if (!await exists(path)) return null;
  const raw = await readTextFile(path);
  try { return parseWorkspace(JSON.parse(raw)); }
  catch {
    // Keep the exact damaged file recoverable before allowing a new workspace to be saved.
    const backup = await join(directory, `workspace-recovery-${Date.now()}.json`);
    await writeTextFile(backup, raw);
    throw new Error(`Не удалось прочитать историю. Исходные данные сохранены: ${backup}`);
  }
}

let queue = Promise.resolve();
export function writeWorkspace(state: AppState): Promise<void> {
  const json = JSON.stringify(state);
  queue = queue.catch(() => {}).then(async () => {
    if (!isTauri()) { localStorage.setItem(KEY, json); return; }
    const directory = await appDataDir();
    await mkdir(directory, { recursive: true });
    const path = await join(directory, 'workspace.json');
    const temporary = await join(directory, 'workspace.pending.json');
    await writeTextFile(temporary, json);
    await rename(temporary, path);
  });
  return queue;
}

/** Enqueue the final snapshot after all pending writes, or await the current queue. */
export function flushWorkspace(state?: AppState): Promise<void> {
  return state === undefined ? queue : writeWorkspace(state);
}
