import {createHash} from 'node:crypto';
import {readFileSync, unlinkSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';

export async function acquireLauncherLock(lockPath) {
  const key = createHash('sha256').update(resolve(lockPath).toLowerCase()).digest('hex').slice(0, 24);
  const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\DabsteB-launcher-${key}` : `${lockPath}.sock`;
  const server = createServer(socket => socket.destroy());
  const ownsLock = await new Promise((resolve, reject) => {
    server.once('error', error => error.code === 'EADDRINUSE' ? resolve(false) : reject(error));
    server.listen(endpoint, () => resolve(true));
  });
  if (!ownsLock) return null;

  // The kernel releases the Windows pipe on process death. The PID file is diagnostics only.
  const record = JSON.stringify({pid: process.pid, startedAt: Date.now() - process.uptime() * 1000});
  const removeRecord = () => {
    try { if (readFileSync(lockPath, 'utf8') === record) unlinkSync(lockPath); } catch {}
  };
  try { writeFileSync(lockPath, record); }
  catch (error) { server.close(); throw error; }
  process.once('exit', removeRecord);
  return async () => {
    process.off('exit', removeRecord);
    removeRecord();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  };
}
