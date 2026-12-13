import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getProvider } from '../config/providers';
import { discoverReasoning, documentedCapability, ollamaCapability, polzaCapability, reasoningBody } from './reasoning';
import { request } from './native';
vi.mock('./native', () => ({ request: vi.fn() }));
const polza = getProvider('polza'); const model = 'deepseek/deepseek-v4.1-flash';
const metadata = () => ({ id: model, top_provider: { name: 'test-route', reasoning: { mandatory: false, default_effort: 'high' }, supported_parameters: ['reasoning', 'reasoning_effort'], capabilities: { reasoning_effort: { status: 'supported', values: ['none', 'low', 'high', 'max'] }, reasoning_toggle: { status: 'supported' } } } });
beforeEach(() => vi.resetAllMocks());
describe('real provider reasoning controls', () => {
  it('uses per-route capability values and never invents medium or xhigh', () => {
    const cap = polzaCapability(polza, model, metadata())!;
    expect(cap.choices.map(choice => choice.id)).toEqual(['none', 'low', 'high', 'max']);
    expect(reasoningBody(polza.endpoint, model, { capability: cap, choice: 'max' })).toEqual({ reasoning: { effort: 'max' }, provider: { only: ['test-route'], allow_fallbacks: false } });
    expect(reasoningBody(polza.endpoint, model, { capability: cap, choice: 'none' })).toHaveProperty('reasoning.effort', 'none');
  });
  it.each(['unknown', 'ignored', 'rejected'])('does not offer an effort that is %s even when legacy model hints list it', status => {
    const data = metadata(); data.top_provider.capabilities.reasoning_effort.status = status; data.top_provider.capabilities.reasoning_toggle.status = 'unknown';
    expect(polzaCapability(polza, model, data)).toBeNull();
  });
  it('never exposes off for mandatory thinking', () => {
    const data = metadata(); data.top_provider.reasoning.mandatory = true;
    expect(polzaCapability(polza, model, data)!.choices.map(choice => choice.id)).toEqual(['low', 'high', 'max']);
  });
  it('uses the adaptive Polza field for a documented Claude model', () => {
    const data = { ...metadata(), id: 'anthropic/claude-opus-4.7' };
    const cap = polzaCapability(polza, data.id, data)!;
    expect(reasoningBody(polza.endpoint, data.id, { capability: cap, choice: 'max' })).toHaveProperty('reasoning', { type: 'adaptive', effort_level: 'max' });
  });
  it('rejects changed models, unsupported levels and unavailable capability instead of silently lowering effort', () => {
    const cap = polzaCapability(polza, model, metadata())!;
    expect(() => reasoningBody(polza.endpoint, 'another-model', { capability: cap, choice: 'max' })).toThrow();
    expect(() => reasoningBody(polza.endpoint, model, { capability: cap, choice: 'medium' })).toThrow();
    expect(() => reasoningBody(polza.endpoint, model, { capability: null, choice: 'max' })).toThrow();
    expect(reasoningBody(polza.endpoint, model, { capability: null, choice: 'auto' })).toEqual({});
  });
  it('distinguishes direct OpenAI models from similarly named unknown variants', () => {
    const provider = getProvider('openai');
    const cap = documentedCapability(provider, 'gpt-6.1-sol')!;
    expect(cap.choices.some(choice => choice.id === 'none')).toBe(false);
    expect(reasoningBody(provider.endpoint, cap.model, { capability: cap, choice: 'max' })).toEqual({ reasoning_effort: 'max' });
    expect(documentedCapability(provider, 'gpt-6.1-sol-unknown')).toBeNull();
    expect(documentedCapability(provider, 'gpt-4o')).toBeNull();
    expect(documentedCapability(provider, 'gpt-5.5')!.choices.map(choice => choice.id)).toEqual(['none', 'low', 'medium', 'high', 'xhigh']);
  });
  it('distinguishes native Claude token budgets from effort levels', () => {
    const provider = getProvider('anthropic'); const cap = documentedCapability(provider, 'claude-sonnet-4-5')!;
    expect(cap.choices.map(choice => choice.id)).toEqual(['off', 'on']);
    expect(reasoningBody(provider.endpoint, cap.model, { capability: cap, choice: 'on', budget: 4096 })).toMatchObject({ thinking: { type: 'enabled', budget_tokens: 4096 } });
    expect(() => reasoningBody(provider.endpoint, cap.model, { capability: cap, choice: 'on', budget: 1 })).toThrow();
    const adaptive = documentedCapability(provider, 'claude-opus-5-5')!;
    expect(adaptive.choices.map(choice => choice.id)).not.toContain('off');
    expect(reasoningBody(provider.endpoint, adaptive.model, { capability: adaptive, choice: 'max' })).toMatchObject({ thinking: { type: 'adaptive' }, output_config: { effort: 'max' } });
  });
  it('reads exact Ollama values, including bool-only and unknown model-defined levels', () => {
    const provider = getProvider('ollama');
    const cap = ollamaCapability(provider, 'custom:tag', { thinking: { values: ['low', 'high'], default: 'low' } })!;
    expect(cap.choices.map(choice => choice.id)).toEqual(['low', 'high']);
    expect(reasoningBody(provider.endpoint, cap.model, { capability: cap, choice: 'high' })).toEqual({ think: 'high' });
    expect(ollamaCapability(provider, 'qwen', { thinking: { values: [false, true] } })!.choices.map(choice => choice.id)).toEqual(['off', 'on']);
    expect(ollamaCapability(provider, 'qwen', { capabilities: ['thinking'] })).toBeNull();
    expect(ollamaCapability(provider, 'qwen', { thinking: { values: [false] } })).toBeNull();
  });
  it('discovers only the selected Polza model or local Ollama metadata', async () => {
    vi.mocked(request).mockResolvedValueOnce(Response.json(metadata()));
    expect(await discoverReasoning(polza, model, '', new AbortController().signal)).not.toBeNull();
    expect(vi.mocked(request).mock.calls[0][0]).toBe('https://polza.ai/api/v1/models/deepseek/deepseek-v4.1-flash');
    vi.mocked(request).mockResolvedValueOnce(Response.json({ thinking: { values: [false, true] } }));
    await discoverReasoning(getProvider('ollama'), 'local:latest', '', new AbortController().signal);
    expect(vi.mocked(request).mock.calls[1][0]).toBe('http://localhost:11434/api/show');
    expect(JSON.parse(String(vi.mocked(request).mock.calls[1][1]?.body))).toEqual({ model: 'local:latest' });
  });
});
