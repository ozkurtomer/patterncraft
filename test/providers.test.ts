import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnthropicProvider } from '../src/llm/anthropic.js';
import { createProvider } from '../src/llm/factory.js';
import { OllamaProvider } from '../src/llm/ollama.js';
import { OpenAICompatibleProvider } from '../src/llm/openai.js';
import { parseTextToolCall, type ChatMessage, type ToolSpec } from '../src/llm/types.js';

const tools: ToolSpec[] = [{ name: 'finish', description: 'done', parameters: { type: 'object', properties: {} } }];
const history: ChatMessage[] = [
  { role: 'system', content: 'sys' },
  { role: 'user', content: 'hi' },
  { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'finish', arguments: { summary: 's' } }] },
  { role: 'tool', toolCallId: 'c1', name: 'finish', content: 'ok' },
];

function mockFetch(body: unknown) {
  const fn = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(body), { status: 200 }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('providers', () => {
  it('Ollama: maps messages/tools and parses tool calls', async () => {
    const fetch = mockFetch({ message: { content: '', tool_calls: [{ function: { name: 'finish', arguments: { summary: 'x' } } }] } });
    const res = await new OllamaProvider('qwen2.5-coder:14b', 'http://localhost:11434/').chat(history, { tools });
    const [url, init] = fetch.mock.calls[0]!;
    const body = JSON.parse(String(init.body));
    expect(url).toBe('http://localhost:11434/api/chat');
    expect(body.stream).toBe(false);
    expect(body.tools[0].function.name).toBe('finish');
    expect(body.messages[3]).toEqual({ role: 'tool', content: 'ok', tool_name: 'finish' });
    expect(res.toolCalls[0]).toMatchObject({ name: 'finish', arguments: { summary: 'x' } });
  });

  it('OpenAI-compatible: sends bearer key and tool_call ids', async () => {
    const fetch = mockFetch({ choices: [{ message: { content: null, tool_calls: [{ id: 'z', type: 'function', function: { name: 'finish', arguments: '{"summary":"y"}' } }] } }] });
    const res = await new OpenAICompatibleProvider('gpt-x', 'https://api.example.com/v1', 'KEY').chat(history, { tools, json: true });
    const [url, init] = fetch.mock.calls[0]!;
    const body = JSON.parse(String(init.body));
    expect(url).toBe('https://api.example.com/v1/chat/completions');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer KEY');
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages[2].tool_calls[0].function.arguments).toBe('{"summary":"s"}');
    expect(body.messages[3]).toEqual({ role: 'tool', tool_call_id: 'c1', content: 'ok' });
    expect(res.toolCalls[0]).toEqual({ id: 'z', name: 'finish', arguments: { summary: 'y' } });
  });

  it('Anthropic: system prompt, alternating turns and tool_result blocks', async () => {
    const fetch = mockFetch({ content: [{ type: 'text', text: 'hm' }, { type: 'tool_use', id: 'tu', name: 'finish', input: { summary: 'z' } }] });
    const res = await new AnthropicProvider('claude-sonnet-5-5', 'https://api.anthropic.com', 'KEY').chat(history, { tools });
    const [url, init] = fetch.mock.calls[0]!;
    const body = JSON.parse(String(init.body));
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect((init.headers as Record<string, string>)['x-api-key']).toBe('KEY');
    expect(body.system).toBe('sys');
    expect(body.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(body.messages[2].content[0]).toEqual({ type: 'tool_result', tool_use_id: 'c1', content: 'ok' });
    expect(body.tools[0].input_schema).toEqual(tools[0]!.parameters);
    expect(res).toMatchObject({ content: 'hm', toolCalls: [{ id: 'tu', name: 'finish', arguments: { summary: 'z' } }] });
  });

  it('surfaces HTTP errors with status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('model not found', { status: 404 })));
    await expect(new OllamaProvider('missing').chat(history)).rejects.toThrow(/HTTP 404: model not found/);
  });

  it('factory picks provider, key env and normalises OLLAMA_HOST', () => {
    process.env.OLLAMA_HOST = '127.0.0.1:11434';
    const p = createProvider({ provider: 'ollama', model: 'm', temperature: 0, maxTokens: 10, timeoutSec: 5 });
    expect(p).toBeInstanceOf(OllamaProvider);
    delete process.env.OLLAMA_HOST;
    expect(createProvider({ provider: 'anthropic', model: 'm', temperature: 0, maxTokens: 10, timeoutSec: 5 }).name).toBe('anthropic');
  });

  it('parses JSON tool calls from plain text', () => {
    expect(parseTextToolCall('I will call {"tool":"finish","arguments":{"summary":"a"}}', ['finish'])).toMatchObject({ name: 'finish', arguments: { summary: 'a' } });
    expect(parseTextToolCall('{"tool":"rm_rf","arguments":{}}', ['finish'])).toBeUndefined();
  });

  it('repairs unescaped quotes and raw newlines in text tool calls from small models', () => {
    const code = 'var reason = $"HTTP {(int)status}";\nlog("a", "b");\nvar x = new[] { "a", "b" };';
    const reply = `{"name": "write_adapted_file", "arguments": {"path": "src/Http/RetryHandler.cs", "content": "${code.replace(/\n/g, '\\n')}", "reason": "adapted"}}`;
    expect(() => JSON.parse(reply)).toThrow();
    const parsed = parseTextToolCall(reply, ['write_adapted_file']);
    expect(parsed).toMatchObject({ name: 'write_adapted_file', arguments: { path: 'src/Http/RetryHandler.cs', content: code, reason: 'adapted' } });

    const rawNewlines = '{"name": "finish", "arguments": {"summary": "line one\nline two", "follow_ups": ["register it", "add "tests""]}}';
    expect(parseTextToolCall(rawNewlines, ['finish'])).toMatchObject({
      arguments: { summary: 'line one\nline two', follow_ups: ['register it', 'add "tests"'] },
    });
  });
});
