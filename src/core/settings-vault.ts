import { invoke } from '@tauri-apps/api/core';
import { PROVIDERS } from '../config/providers';
import { isTauri } from './native';
import type { AppSettings } from './types';
import type { HttpTool } from './custom-tools';

const BACKUP = 'ai-hub-settings-before-model-catalog-v1';
const searchConnections = { tavily: 'https://api.tavily.com/search', brave: 'https://api.search.brave.com', serper: 'https://google.serper.dev' };
const toolTarget = (tool: HttpTool) => JSON.stringify(['http', tool.id, tool.endpoint, tool.keyHeader || 'Authorization']);

function modelAndSearchTargets(settings: AppSettings): Map<string, string> {
  const entries = [...PROVIDERS, ...(settings.customProviders || [])].map(provider => [
    provider.id, JSON.stringify(['model', provider.id, provider.protocol || 'openai', provider.endpoint, provider.modelsEndpoint || '']),
  ] as const);
  return new Map([...entries, ...Object.entries(searchConnections).map(([name, url]) => [name, JSON.stringify(['search', name, url])] as const)]);
}
function credentialValues(settings: AppSettings): Map<string, string> {
  const credentials = new Map([...modelAndSearchTargets(settings)].map(([name, target]) => [target, settings.apiKeys[name] || '']));
  for (const tool of [...(settings.customTools || []), settings.customSearch, settings.customLocalSearch]) {
    if (tool) credentials.set(toolTarget(tool), tool.key || '');
  }
  return credentials;
}

export function settingsSecrets(settings: AppSettings): string[] {
  return [...credentialValues(settings).values()].filter(Boolean);
}

function withKeys(settings: AppSettings, keys: Map<string, string>): AppSettings {
  const apiKeys = { ...settings.apiKeys };
  for (const [name, target] of modelAndSearchTargets(settings)) {
    if (keys.has(target)) apiKeys[name] = keys.get(target)!;
  }
  const hydrate = (tool: HttpTool) => ({ ...tool, key: keys.get(toolTarget(tool)) ?? tool.key });
  return { ...settings, apiKeys, customTools: settings.customTools?.map(hydrate),
    customSearch: settings.customSearch && hydrate(settings.customSearch),
    customLocalSearch: settings.customLocalSearch && hydrate(settings.customLocalSearch) };
}

export interface CredentialState {
  // A failed read is different from a successful read of an empty slot.
  failed: Map<string, string>;
  committed: Map<string, string>;
  merge: (current: AppSettings) => AppSettings;
}

export async function restoreCredentials(settings: AppSettings, previous?: CredentialState): Promise<CredentialState> {
  const committed = previous?.committed ?? new Map<string, string>();
  const failed = new Map<string, string>();
  const loaded = new Map<string, string>();
  const initial = previous?.failed ?? credentialValues(settings);
  const currentTargets = credentialValues(settings);

  if (isTauri()) await Promise.all([...initial].map(async ([connection, legacy]) => {
    if (!currentTargets.has(connection)) return;
    try {
      const saved = await invoke<string | null>('credential_read', { connection });
      if (saved === null && legacy) await invoke('credential_write', { connection, key: legacy });
      const value = saved ?? legacy;
      committed.set(connection, value);
      loaded.set(connection, value);
    } catch {
      failed.set(connection, legacy);
    }
  }));
  return {
    failed, committed,
    merge(current) {
      // Preserve connection edits and keys entered while a read was in flight.
      const keys = credentialValues(current);
      const unchanged = new Map([...loaded].filter(([target]) => keys.get(target) === initial.get(target)));
      return unchanged.size ? withKeys(current, unchanged) : current;
    },
  };
}

function withoutSecrets<T extends Partial<AppSettings>>(settings: T): T {
  const remove = (tool: HttpTool) => ({ ...tool, key: undefined });
  return { ...settings, apiKeys: settings.apiKeys?.searxng ? { searxng: settings.apiKeys.searxng } : {},
    customTools: settings.customTools?.map(remove),
    customSearch: settings.customSearch && remove(settings.customSearch),
    customLocalSearch: settings.customLocalSearch && remove(settings.customLocalSearch) };
}

export function readSettings(storageKey: string): Partial<AppSettings> {
  const stored = JSON.parse(localStorage.getItem(storageKey) || '{}');
  const pending = localStorage.getItem(storageKey + '.preferences');
  if (!pending) return stored;
  // Until legacy migration succeeds, leave the original record untouched.
  // Only restore keys whose connection identity still matches exactly.
  const legacy = credentialValues({ ...stored, apiKeys: stored.apiKeys || {} });
  return withKeys(JSON.parse(pending), legacy);
}

let writeQueue = Promise.resolve();
export function saveSettings(storageKey: string, settings: AppSettings, vault: CredentialState): Promise<void> {
  const { committed, failed } = vault;
  writeQueue = writeQueue.catch(() => {}).then(async () => {
    const next = credentialValues(settings);
    const safeSettings = JSON.stringify(withoutSecrets(settings));
    const pendingKey = storageKey + '.preferences';
    if ([...failed].some(([target, legacy]) => legacy && next.has(target))) {
      localStorage.setItem(pendingKey, safeSettings);
    } else {
      localStorage.setItem(storageKey, safeSettings);
      localStorage.removeItem(pendingKey);
    }
    const backup = localStorage.getItem(BACKUP);
    if (backup) {
      let sanitized: string;
      try { sanitized = JSON.stringify(withoutSecrets(JSON.parse(backup))); } catch { sanitized = '{}'; }
      if (sanitized !== backup) localStorage.setItem(BACKUP, sanitized);
    }

    if (!isTauri()) return;
    const writes: Promise<void>[] = [];
    for (const connection of new Set([...committed.keys(), ...next.keys()])) {
      if (failed.has(connection)) continue;
      const key = next.get(connection) || '';
      if (key === (committed.get(connection) || '')) continue;
      writes.push(invoke('credential_write', { connection, key: key || null }).then(() => {
        if (key) committed.set(connection, key);
        else committed.delete(connection);
      }));
    }
    // Drain every write before processing another snapshot, even after errors.
    const results = await Promise.allSettled(writes);
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  });
  return writeQueue;
}
