import {capabilitiesFromMetadata} from '../model-capabilities';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { request } from '../native';
import { fetchModels, streamChat, type StreamChunk } from './openai-compatible';
import { documentedCapability, ollamaCapability, polzaCapability } from '../reasoning';
import { getProvider } from '../../config/providers';

vi.mock('../native', () => ({ request: vi.fn() }));
const params = { endpoint: 'http://test/chat', model: 'test', messages: [] };
const encoder = new TextEncoder();
function response(chunks: string[]) {
  return new Response(new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(encoder.encode(chunk)); controller.close(); } }));
}
async function collect() { const result: StreamChunk[] = []; for await (const chunk of streamChat(params)) result.push(chunk); return result; }
beforeEach(() => vi.resetAllMocks());

describe('SSE transport', () => {
  it('honors the Anthropic output budget and reports max_tokens truncation instead of successful completion',async()=>{
    vi.mocked(request).mockResolvedValue(response(['data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}\n\n','data: {"type":"message_stop"}\n\n']));
    const collectAnthropic=async()=>{for await(const _ of streamChat({...params,capabilities:{...capabilitiesFromMetadata(params,'anthropic',{max_context_length:131072}),counter:undefined},protocol:'anthropic',maxOutputTokens:32768})){};};
    await expect(collectAnthropic()).rejects.toThrow('лимит 32768');
    expect(JSON.parse(String(vi.mocked(request).mock.calls[0][1]?.body)).max_tokens).toBe(32768);
  });
  it('decodes reasoning and content across arbitrary chunks, CRLF and final unterminated events', async () => {
    const text = ': heartbeat\r\ndata: {"choices":[{"delta":{"reasoning_content":"план"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":"Привет"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":"!"}}]}';
    vi.mocked(request).mockResolvedValue(response(text.split('')));
    expect(await collect()).toEqual([{ type: 'reasoning', text: 'план' }, { type: 'content', text: 'Привет' }, { type: 'content', text: '!' }]);
    expect(JSON.parse(String(vi.mocked(request).mock.calls[0][1]?.body))).not.toHaveProperty('tools');
  });
  it('preserves multibyte UTF-8 sequences split between network packets', async () => {
    const bytes = encoder.encode('data: {"choices":[{"delta":{"content":"Привет 👋"}}]}\n\n');
    vi.mocked(request).mockResolvedValue(new Response(new ReadableStream({ start(controller) { for (const byte of bytes) controller.enqueue(new Uint8Array([byte])); controller.close(); } })));
    expect(await collect()).toEqual([{ type: 'content', text: 'Привет 👋' }]);
  });
  it('stops at DONE and releases the reader', async () => {
    const res = response(['data: [DONE]\n\n', 'data: invalid\n\n']);
    vi.mocked(request).mockResolvedValue(res);
    expect(await collect()).toEqual([]);
    expect(res.body?.locked).toBe(false);
  });
  it('surfaces provider errors inside a successful HTTP stream', async () => {
    vi.mocked(request).mockResolvedValue(response(['data: {"error":{"message":"quota exceeded"}}\n\n']));
    await expect(collect()).rejects.toThrow('quota exceeded');
  });
  it('does not silently discard malformed SSE', async () => {
    vi.mocked(request).mockResolvedValue(response(['data: not-json\n\n']));
    await expect(collect()).rejects.toThrow('SSE');
  });
  it('surfaces structured HTTP errors', async () => {
    vi.mocked(request).mockResolvedValue(new Response('{"error":{"message":"invalid key"}}', { status: 401 }));
    await expect(collect()).rejects.toThrow('HTTP 401: invalid key');
  });
  it('cancels an in-flight stream without waiting for more content', async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const res = new Response(new ReadableStream({ cancel }));
    vi.mocked(request).mockResolvedValue(res);
    const next = streamChat({ ...params, signal: controller.signal }).next();
    await vi.waitFor(() => expect(res.body?.locked).toBe(true));
    controller.abort();
    await expect(next).rejects.toThrow();
    expect(cancel).toHaveBeenCalled();
    expect(res.body?.locked).toBe(false);
  });
});

describe('model discovery', () => {
  it('supports OpenAI and Ollama lists and filters invalid model IDs', async () => {
    vi.mocked(request).mockResolvedValueOnce(Response.json({ data: [{ id: 'gpt' }, { id: 5 }, {}] }));
    expect(await fetchModels('http://test/models')).toEqual(['gpt']);
    vi.mocked(request).mockResolvedValueOnce(Response.json({ models: [{ name: 'qwen' }, { name: 'qwen' }] }));
    expect(await fetchModels('http://test/models')).toEqual(['qwen']);
  });
});

describe('native thinking transports', () => {
  async function run(options: Parameters<typeof streamChat>[0]) { const chunks: StreamChunk[] = []; for await (const chunk of streamChat({...options,capabilities:{...capabilitiesFromMetadata(options,options.providerId==='anthropic'?'anthropic':options.providerId==='ollama'?'ollama':new URL(options.endpoint).hostname==='api.openai.com'?'openai':'compatible',{max_context_length:131072}),counter:undefined}})) chunks.push(chunk); return chunks; }
  it('sends direct OpenAI effort as a real request field without modifying the prompt', async () => {
    const provider = getProvider('openai'); const cap = documentedCapability(provider, 'gpt-6.1-terra')!;
    vi.mocked(request).mockResolvedValue(response(['data: [DONE]\n\n']));
    await run({ endpoint: provider.endpoint, providerId: provider.id, model: cap.model, messages: [{ role: 'user', content: 'Hello' }], reasoning: { capability: cap, choice: 'max' } });
    const body = JSON.parse(String(vi.mocked(request).mock.calls[0][1]?.body));
    expect(body.reasoning_effort).toBe('max'); expect(body.messages).toEqual([{ role: 'user', content: 'Hello' }]);
  });
  it('sends the Polza nested reasoning contract and pins the validated route', async () => {
    const provider = getProvider('polza'); const model = 'deepseek/deepseek-v4.1-flash';
    const cap = polzaCapability(provider, model, { id: model, top_provider: { name: 'route', supported_parameters: ['reasoning'], capabilities: { reasoning_effort: { status: 'supported', values: ['low', 'max'] } } } })!;
    vi.mocked(request).mockResolvedValue(response(['data: [DONE]\n\n']));
    await run({ ...params, endpoint: provider.endpoint, model, reasoning: { capability: cap, choice: 'max' } });
    const body = JSON.parse(String(vi.mocked(request).mock.calls[0][1]?.body));
    expect(body).not.toHaveProperty('reasoning_effort'); expect(body.reasoning).toEqual({ effort: 'max' }); expect(body.provider.allow_fallbacks).toBe(false);
  });
  it('uses Anthropic authentication, system and thinking block deltas', async () => {
    const provider = getProvider('anthropic'); const cap = documentedCapability(provider, 'claude-sonnet-4-5')!;
    vi.mocked(request).mockResolvedValue(response(['event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"plan"}}\n\nevent: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"answer"}}\n\ndata: {"type":"message_stop"}\n\n']));
    expect(await run({ endpoint: provider.endpoint, providerId: provider.id, apiKey: 'test-key', model: cap.model, messages: [{ role: 'system', content: 'rules' }, { role: 'user', content: [{ type: 'text', text: 'Hello' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } }] }], reasoning: { capability: cap, choice: 'on', budget: 2048 } })).toEqual([{ type: 'reasoning', text: 'plan' }, { type: 'content', text: 'answer' }]);
    const options = vi.mocked(request).mock.calls[0][1]!; const body = JSON.parse(String(options.body));
    expect(provider.endpoint).toBe('https://api.anthropic.com/v1/messages');
    expect(options.headers).toHaveProperty('x-api-key', 'test-key'); expect(options.headers).not.toHaveProperty('Authorization');
    expect(body.system).toBe('rules'); expect(body.messages).toHaveLength(1); expect(body.messages[0].content[1].source.type).toBe('base64'); expect(body.thinking.budget_tokens).toBe(2048);
  });
  it('uses Ollama native think and reads NDJSON over arbitrary UTF-8 packet boundaries', async () => {
    const provider = getProvider('ollama'); const cap = ollamaCapability(provider, 'custom', { thinking: { values: ['low', 'high'] } })!;
    const bytes = encoder.encode('{"message":{"thinking":"план"},"done":false}\n{"message":{"content":"Привет"},"done":true}');
    vi.mocked(request).mockResolvedValue(new Response(new ReadableStream({ start(controller) { for (const byte of bytes) controller.enqueue(new Uint8Array([byte])); controller.close(); } })));
    expect(await run({ ...params,context:{window:16384,source:'fallback'}, endpoint: provider.endpoint, providerId: provider.id, model: cap.model, reasoning: { capability: cap, choice: 'high' } })).toEqual([{ type: 'reasoning', text: 'план' }, { type: 'content', text: 'Привет' }]);
    expect(vi.mocked(request).mock.calls[0][0]).toBe('http://localhost:11434/api/chat');
    expect(JSON.parse(String(vi.mocked(request).mock.calls[0][1]?.body)).think).toBe('high');
  });
  it('rejects an unsupported selection before any request and never silently retries it as auto', async () => {
    await expect(run({ ...params, reasoning: { capability: null, choice: 'max' } })).rejects.toThrow(); expect(request).not.toHaveBeenCalled();
  });
  it('reports a server-rejected effort with allowed alternatives and makes no downgraded retry',async()=>{
    const provider=getProvider('openai'),cap=documentedCapability(provider,'gpt-6.1-sol')!;
    vi.mocked(request).mockResolvedValue(new Response('{"error":{"message":"reasoning_effort is not supported on this route"}}',{status:400}));
    await expect(run({...params,endpoint:provider.endpoint,providerId:provider.id,model:cap.model,reasoning:{capability:cap,choice:'max'}})).rejects.toThrow('Повтор с другим уровнем автоматически не выполняется');expect(request).toHaveBeenCalledTimes(1);
  });
  it('rejects a reasoning capability belonging to another connection even at the same URL and model ID',async()=>{
    const provider=getProvider('openai'),cap=documentedCapability(provider,'gpt-6.1-sol')!;
    await expect(run({...params,endpoint:provider.endpoint,providerId:'custom-other',model:cap.model,reasoning:{capability:cap,choice:'max'}})).rejects.toThrow('подключения');expect(request).not.toHaveBeenCalled();
  });
});
