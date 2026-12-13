// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReasoningSelector, useReasoning } from './ReasoningSelector';
import { getProvider } from '../config/providers';
import { discoverReasoning, documentedCapability } from '../core/reasoning';
vi.mock('../core/reasoning', async original => ({ ...await original<object>(), discoverReasoning: vi.fn() }));
beforeEach(() => vi.resetAllMocks()); afterEach(cleanup);
function Harness({ model, preference = 'auto', onChange = vi.fn() }: { model: string; preference?: string; onChange?: (choice: string) => void }) {
  const state = useReasoning(getProvider('openai'), model, '', { choice: preference });
  return <ReasoningSelector state={state} onChange={onChange}/>;
}
it('shows exact levels and lets the user select a real max', async () => {
  vi.mocked(discoverReasoning).mockResolvedValue(documentedCapability(getProvider('openai'), 'gpt-6.1-sol'));
  const changed = vi.fn(); render(<Harness model="gpt-6.1-sol" onChange={changed}/>);
  await screen.findByRole('option', { name: 'Максимальное · max' }); expect(screen.queryByRole('option', { name: /Insta/ })).toBeNull();
  await userEvent.selectOptions(screen.getByLabelText('Режим мышления'), 'max'); expect(changed).toHaveBeenCalledWith('max', 4096);
});
it('ignores stale discovery responses after switching models', async () => {
  let oldResult!: (value: ReturnType<typeof documentedCapability>) => void;
  vi.mocked(discoverReasoning).mockImplementationOnce(() => new Promise(resolve => { oldResult = resolve; })).mockResolvedValueOnce(null);
  const view = render(<Harness model="gpt-6.1-sol"/>); view.rerender(<Harness model="unknown"/>);
  await screen.findByText('Режимы не подтверждены'); oldResult(documentedCapability(getProvider('openai'), 'gpt-6.1-sol'));
  await waitFor(() => expect(screen.queryByRole('option', { name: /Максимальное/ })).toBeNull());
});
it('uses Auto with a visible explanation for an incompatible saved setting without deleting it', async () => {
  vi.mocked(discoverReasoning).mockResolvedValue(null); render(<Harness model="unknown" preference="max"/>);
  await screen.findByText('Режимы не подтверждены'); expect((screen.getByLabelText('Режим мышления') as HTMLSelectElement).value).toBe('auto');
  expect(screen.getByRole('status').textContent).toContain('исходная настройка сохранена');
});
