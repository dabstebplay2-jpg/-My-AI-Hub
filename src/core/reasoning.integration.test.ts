import { writeFileSync, mkdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { getProvider } from '../config/providers';
import { polzaCapability, reasoningBody } from './reasoning';

// Read public model metadata only: no credentials, no chat completion, no paid generation.
it.skipIf(process.env.AI_HUB_REASONING_LIVE !== '1')('validates the live Polza model capabilities and serializes their exact levels', async () => {
  const provider = getProvider('polza'); const model = 'deepseek/deepseek-v4.1-flash';
  const response = await fetch(`https://polza.ai/api/v1/models/${model}`, { signal: AbortSignal.timeout(10_000) });
  expect(response.ok).toBe(true); const data: unknown = await response.json();
  const cap = polzaCapability(provider, model, data); expect(cap).not.toBeNull();
  const requests = cap!.choices.map(choice => ({ choice: choice.id, body: reasoningBody(provider.endpoint, model, { capability: cap, choice: choice.id }) }));
  expect(requests.length).toBeGreaterThan(0); expect(requests.every(item => !('reasoning_effort' in item.body))).toBe(true);
  mkdirSync('artifacts', { recursive: true }); writeFileSync('artifacts/reasoning-validation.json', JSON.stringify({ checkedAt: new Date().toISOString(), model, route: cap!.route, choices: cap!.choices, requests, note: 'Public metadata check; requests serialized only, no inference performed.' }, null, 2));
}, 15_000);
