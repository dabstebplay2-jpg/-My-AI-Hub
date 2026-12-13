import {afterEach, beforeEach, expect, test} from 'vitest';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {acquireLauncherLock} from './launcher-lock.mjs';

let folder;
let lockPath;
const unlock = [];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'dabsteb-launcher-'));
  lockPath = join(folder, 'launcher.pid');
});

afterEach(async () => {
  for (const release of unlock.splice(0)) await release();
  rmSync(lockPath, {force: true});
  rmdirSync(folder);
});

async function acquire() {
  const release = await acquireLauncherLock(lockPath);
  if (release) unlock.push(release);
  return release;
}

test('only one simultaneous launcher acquires the lock', async () => {
  const claimants = await Promise.all(Array.from({length: 8}, acquire));
  expect(claimants.filter(Boolean)).toHaveLength(1);
  expect(JSON.parse(readFileSync(lockPath, 'utf8')).pid).toBe(process.pid);
});

test('a stale or unrelated PID does not block the kernel lock', async () => {
  writeFileSync(lockPath, String(process.pid + 1));
  expect(await acquire()).toBeTypeOf('function');
});

test('a misleading PID file cannot bypass a running launcher', async () => {
  await acquire();
  writeFileSync(lockPath, 'broken');
  expect(await acquire()).toBeNull();
});

test('the lock is available again after a normal release', async () => {
  await acquire();
  await unlock.pop()();
  expect(await acquire()).toBeTypeOf('function');
});

test.runIf(process.platform === 'win32')('a terminated launcher leaves a reclaimable lock', async () => {
  const moduleUrl = new URL('./launcher-lock.mjs', import.meta.url).href;
  const source = `import {acquireLauncherLock} from ${JSON.stringify(moduleUrl)};
    if (await acquireLauncherLock(process.argv[1])) process.stdout.write('ready');`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', source, lockPath], {windowsHide: true});
  const exited = once(child, 'exit');
  try {
    const [ready] = await Promise.race([once(child.stdout, 'data'), exited]);
    expect(String(ready)).toBe('ready');
    expect(await acquire()).toBeNull();
  } finally {
    child.kill();
    await exited;
  }
  expect(await acquire()).toBeTypeOf('function');
});
