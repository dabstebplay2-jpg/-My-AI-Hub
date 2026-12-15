// @vitest-environment jsdom
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {invoke} from '@tauri-apps/api/core';
import {flushWorkspace} from '../core/storage';
import {CrashRecovery} from './CrashRecovery';

const listeners = new Map<string, (event: {payload: unknown}) => void>();
vi.mock('@tauri-apps/api/core', () => ({isTauri: () => true, invoke: vi.fn()}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, callback: (event: {payload: unknown}) => void) => {
    listeners.set(name, callback);
    return () => listeners.delete(name);
  },
}));
vi.mock('../core/storage', () => ({flushWorkspace: vi.fn()}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(invoke).mockResolvedValue(null);
  vi.mocked(flushWorkspace).mockResolvedValue();
});
afterEach(cleanup);

it('acknowledges a pending tray exit after the app crashes without writing an empty snapshot', async () => {
  vi.mocked(invoke).mockResolvedValueOnce(4);
  render(<CrashRecovery error={new Error('render failed')}/>);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('runtime_exit_finished', {id: 4, error: null}));
  expect(invoke).toHaveBeenCalledWith('runtime_drain', {id: 4});
  expect(flushWorkspace).toHaveBeenCalledExactlyOnceWith();
  act(() => listeners.get('runtime-exit-requested')!({payload: 4}));
  expect(flushWorkspace).toHaveBeenCalledTimes(1);
});

it('requires an explicit choice to abandon a failed queued write', async () => {
  vi.mocked(flushWorkspace).mockRejectedValue(new Error('write failed'));
  render(<CrashRecovery error={new Error('render failed')}/>);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('runtime_exit_pending'));
  act(() => listeners.get('runtime-exit-requested')!({payload: 5}));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('runtime_exit_finished', {id: 5, error: 'write failed'}));
  act(() => listeners.get('runtime-exit-failed')!({payload: 'write failed'}));
  fireEvent.click(screen.getByRole('button', {name: 'Выйти без сохранения'}));
  expect(invoke).toHaveBeenCalledWith('runtime_request_exit');
  act(() => listeners.get('runtime-exit-requested')!({payload: 6}));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('runtime_exit_finished', {id: 6, error: null}));
  expect(flushWorkspace).toHaveBeenCalledTimes(1);
});
