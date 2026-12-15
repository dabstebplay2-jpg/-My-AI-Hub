// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryPanel } from './MemoryPanel';
import { relevantMemory } from '../core/request-context';
import { normalizeMemories } from '../core/memory';

afterEach(cleanup);

it('only enables proposed facts for prompts after the user confirms them', async () => {
  const user = userEvent.setup();
  const onUpdate = vi.fn();
  const items = normalizeMemories([{ id: 'm', text: 'Предпочитает краткие ответы', pending: true }]);
  render(<MemoryPanel items={items} onUpdate={onUpdate} onClose={vi.fn()} onOpen={vi.fn()}/>);
  expect(relevantMemory(items, 'Привет')).toBe('');
  await user.click(screen.getByRole('button', { name: 'Подтвердить' }));
  const confirmed = normalizeMemories(onUpdate.mock.calls[0][0]);
  expect(relevantMemory(confirmed, 'Привет')).toBe(items[0].text);
});
