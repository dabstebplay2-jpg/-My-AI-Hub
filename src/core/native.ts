import { invoke, isTauri } from '@tauri-apps/api/core';
import { join, normalize, downloadDir } from '@tauri-apps/api/path';
import { open, save } from '@tauri-apps/plugin-dialog';
import { readFile, readTextFile, stat, writeTextFile, writeFile } from '@tauri-apps/plugin-fs';
import { fetch as nativeFetch } from '@tauri-apps/plugin-http';
import { open as openExternal } from '@tauri-apps/plugin-shell';
import { MAX_BACKUP_BYTES,errorMessage } from './types';

export { isTauri };

export function requireDesktop(): void {
  if (!isTauri()) throw new Error('Доступ к диску доступен в приложении DabsteB (DB AI). Запустите npm run tauri:dev.');
}

export async function request(url: string | URL, options?: RequestInit): Promise<Response> {
  // The plugin uses Rust reqwest; never retry a failed desktop request through WebView fetch/CORS.
  try{return await (isTauri() ? nativeFetch(String(url), { ...options, connectTimeout: 3000, ...(options?.redirect === 'error' ? { maxRedirections: 0 } : {}) }) : fetch(url, options));}
  catch(error){throw error instanceof Error?error:new Error(errorMessage(error));}
}

export async function requestBackgroundJson(url: string, body: string, timeoutMs: number, signal: AbortSignal): Promise<Response> {
  if (!isTauri()) return request(url, {method: 'POST', body, signal, headers: {'Content-Type': 'application/json'}});
  signal.throwIfAborted();
  const id = crypto.randomUUID();
  await invoke('background_http_reserve', {id});
  const cancel = () => { void invoke('background_http_cancel', {id}).catch(() => {}); };
  signal.addEventListener('abort', cancel, {once: true});
  try {
    signal.throwIfAborted();
    const reply = await invoke<{status:number; body:string}>('background_http_send', {id, url, body, timeoutMs});
    signal.throwIfAborted();
    return new Response(reply.body || null, {status:reply.status});
  } finally {
    signal.removeEventListener('abort', cancel);
    // A cancellation before send still needs to release the reservation.
    await invoke('background_http_cancel', {id}).catch(() => {});
  }
}

export function safeWebUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export async function openWebUrl(value: string): Promise<void> {
  const url = safeWebUrl(value);
  if (!url) throw new Error('Некорректная ссылка.');
  if (isTauri()) await openExternal(url);
  else window.open(url, '_blank', 'noopener,noreferrer');
}

export function absolutePath(path: string): boolean {
  return /^(?:[a-z]:[\\/]|\\\\|\/)/i.test(path);
}

export async function resolveFilePath(path: string, directory: string | null): Promise<string> {
  requireDesktop();
  if(path==='@downloads')return downloadDir();
  if (absolutePath(path)) return normalize(path);
  if (!directory) throw new Error('Выберите папку или укажите абсолютный путь к файлу.');
  return path && path !== '.' ? join(directory, path) : directory;
}

export async function chooseDirectory(): Promise<string | null> {
  requireDesktop();
  return open({ directory: true, multiple: false, title: 'Рабочая папка DabsteB (DB AI)' });
}

export async function chooseFiles(imagesOnly = false): Promise<File[]> {
  requireDesktop();
  const paths = await open({ multiple: true, directory: false, title: 'Прикрепить файлы',
    ...(imagesOnly ? { filters: [{ name: 'Изображения', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }] } : {}),
  });
  if (!paths) return [];
  return Promise.all(paths.map(async path => {
    if ((await stat(path)).size > 20 * 1024 * 1024) throw new Error('Максимальный размер вложения — 20 МБ.');
    const data = await readFile(path);
    const name = path.split(/[\\/]/).pop() || 'file';
    const ext = name.split('.').pop()?.toLowerCase() || '';
    const mime: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
    return new File([data], name, { type: mime[ext] || 'application/octet-stream' });
  }));
}

export async function saveArtifact(content: string): Promise<void> {
  return saveTextFile(content, 'artifact.md');
}

export async function saveTextFile(content: string | Uint8Array<ArrayBuffer>, filename: string): Promise<void> {
  if (!isTauri()) {
    const url = URL.createObjectURL(new Blob([content], { type: typeof content!=='string'?'application/octet-stream':filename.endsWith('.json') ? 'application/json' : 'text/plain;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = filename; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000); return;
  }
  requireDesktop();
  const extension = filename.split('.').pop() || 'txt';
  const path = await save({ defaultPath: filename, filters: [{ name: 'Файл', extensions: [extension] }] });
  if (!path) return;
  if (typeof content==='string') await writeTextFile(path, content);
  else await writeFile(path,content);
}

export async function readBackupFile(): Promise<string | null> {
  requireDesktop();
  const path = await open({ multiple: false, filters: [{ name: 'DabsteB (DB AI) JSON', extensions: ['json'] }] });
  if (!path) return null;
  if ((await stat(path)).size > MAX_BACKUP_BYTES) throw new Error('Резервная копия больше 200 МБ.');
  return readTextFile(path);
}
