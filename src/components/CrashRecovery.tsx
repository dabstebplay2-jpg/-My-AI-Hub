import {useEffect, useRef, useState} from 'react';
import {invoke, isTauri} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';
import {flushWorkspace} from '../core/storage';
import {errorMessage} from '../core/types';

/** App and its exit listener are unmounted here. Only wait for existing writes.
 * Replacing the workspace with a new snapshot after a crash could erase history. */
export function CrashRecovery({error}: {error: unknown}) {
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const [writeFailed, setWriteFailed] = useState(false);
  const discard = useRef(false);
  const desktop = isTauri();

  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    let active: number | undefined;
    const failed = (reason: unknown) => {
      if (disposed) return;
      active = undefined;
      discard.current = false;
      setBusy(false);
      setFailure(errorMessage(reason));
    };
    async function exit(id: number) {
      if (disposed || id === active) return;
      active = id;
      setBusy(true);
      let error: string | null = null;
      try {
        await invoke('runtime_drain', {id});
        if (!discard.current) {
          await flushWorkspace().catch(reason => {
            setWriteFailed(true);
            throw reason;
          });
        }
      } catch (reason) {
        error = errorMessage(reason);
      }
      if (active === id) await invoke('runtime_exit_finished', {id, error});
    }
    const start = (id: number) => { void exit(id).catch(failed); };
    const listeners = [
      listen<number>('runtime-exit-requested', ({payload}) => start(payload)),
      listen<string>('runtime-exit-failed', ({payload}) => failed(payload)),
    ];
    // The tray may already have requested exit when the crash happened.
    void Promise.all(listeners).then(() => invoke<number | null>('runtime_exit_pending'))
      .then(id => { if (id !== null) start(id); }).catch(failed);
    return () => {
      disposed = true;
      for (const listener of listeners) void listener.then(unlisten => unlisten()).catch(() => {});
    };
  }, [desktop]);

  async function recover(action: 'reload' | 'exit') {
    setBusy(true);
    setFailure('');
    try {
      if (action === 'exit') {
        discard.current = writeFailed;
        await invoke('runtime_request_exit');
      } else {
        if (!writeFailed) await flushWorkspace().catch(reason => {
          setWriteFailed(true);
          throw reason;
        });
        window.location.reload();
      }
    } catch (reason) {
      discard.current = false;
      setBusy(false);
      setFailure(errorMessage(reason));
    }
  }

  return <main style={{padding: '20px', background: '#1e1e1e', color: '#eee', height: '100vh', overflow: 'auto'}}>
    <h2>Произошла ошибка интерфейса</h2>
    <p>При перезапуске откроется последняя сохранённая история. Несохранённые изменения могут быть потеряны.</p>
    {failure && <p role="alert">{failure}</p>}
    <button className="btn-primary" disabled={busy} onClick={() => void recover('reload')}>
      {writeFailed ? 'Перезапустить без сохранения' : 'Перезапустить интерфейс'}
    </button>
    {desktop && <button className="secondary-btn" disabled={busy} onClick={() => void recover('exit')}>
      {writeFailed ? 'Выйти без сохранения' : 'Выйти из приложения'}
    </button>}
    <details><summary>Подробности ошибки</summary>
      <pre style={{whiteSpace: 'pre-wrap'}}>{error instanceof Error ? error.stack || error.message : errorMessage(error)}</pre>
    </details>
  </main>;
}
