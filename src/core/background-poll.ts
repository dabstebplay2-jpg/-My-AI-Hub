import {listen} from '@tauri-apps/api/event';
import {isTauri, request, requestBackgroundJson} from './native';

interface PollOptions<T> {
  signal: AbortSignal;
  timeoutMs: number;
  retryMs: number;
  transport?: 'plugin' | 'bounded';
  next: () => {url: string; init?: RequestInit};
  consume: (payload: T) => void | Promise<void>;
  onRetry?: (reason: 'resume' | 'timeout' | 'transport', error: unknown) => void | Promise<void>;
}

function delayUnlessStopped(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, {once: true});
  });
}

/** A serial, cancellable JSON poll. The caller owns the cursor and commits it in consume(). */
export async function runBackgroundPoll<T>(options: PollOptions<T>): Promise<void> {
  let pending: AbortController | undefined;
  const unsubscribe = isTauri() ? await listen('runtime-resumed', () => pending?.abort()) : undefined;
  try {
    while (!options.signal.aborted) {
      const {url, init} = options.next();
      const attempt = new AbortController();
      const deadline = AbortSignal.timeout(options.timeoutMs);
      const signal = AbortSignal.any([options.signal, attempt.signal, deadline]);
      pending = attempt;
      let payload: T;
      try {
        const response = options.transport === 'plugin'
          ? await request(url, {...init, signal})
          : await requestBackgroundJson(url, String(init?.body ?? ''), options.timeoutMs + 500, signal);
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error(`HTTP ${response.status}`);
        }
        payload = await response.json() as T;
        signal.throwIfAborted();
      } catch (error) {
        pending = undefined;
        if (options.signal.aborted) return;
        await options.onRetry?.(attempt.signal.aborted ? 'resume' : deadline.aborted ? 'timeout' : 'transport', error);
        await delayUnlessStopped(options.retryMs, options.signal);
        continue;
      }
      pending = undefined;
      // Processing errors leave the loop. A failed consumer may already have side effects.
      await options.consume(payload);
    }
  } finally {
    unsubscribe?.();
  }
}
