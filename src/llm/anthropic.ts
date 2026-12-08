import { LLMError, postJson, type ChatMessage, type ChatOptions, type ChatResponse, type LLMProvider } from './types.js';

type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string };

interface AnthropicResponse {
  content?: Block[];
  usage?: { input_tokens?: number; output_tokens?: number };
}

/** Anthropic Messages API (or any gateway exposing the same /v1/messages shape). */
export class AnthropicProvider implements LLMProvider {
  readonly name = 'anthropic';

  constructor(
    readonly model: string,
    private readonly baseUrl = 'https://api.anthropic.com',
    private readonly apiKey: string | undefined,
    private readonly timeoutSec = 180,
    private readonly defaults: { temperature?: number; maxTokens?: number } = {},
  ) {}

  async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<ChatResponse> {
    if (!this.apiKey) throw new LLMError('Anthropic provider needs an API key (set ANTHROPIC_API_KEY).');
    const system = messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');

    // Anthropic requires alternating user/assistant turns; tool results are user-turn blocks.
    const turns: Array<{ role: 'user' | 'assistant'; content: Block[] }> = [];
    const push = (role: 'user' | 'assistant', block: Block) => {
      const last = turns[turns.length - 1];
      if (last && last.role === role) last.content.push(block);
      else turns.push({ role, content: [block] });
    };
    for (const m of messages) {
      if (m.role === 'system') continue;
      if (m.role === 'user') push('user', { type: 'text', text: m.content });
      else if (m.role === 'tool') push('user', { type: 'tool_result', tool_use_id: m.toolCallId, content: m.content });
      else {
        if (m.content) push('assistant', { type: 'text', text: m.content });
        for (const c of m.toolCalls ?? []) push('assistant', { type: 'tool_use', id: c.id, name: c.name, input: c.arguments });
      }
    }

    const body: Record<string, unknown> = {
      model: this.model,
      max_tokens: options.maxTokens ?? this.defaults.maxTokens ?? 4096,
      temperature: options.temperature ?? this.defaults.temperature ?? 0.1,
      messages: turns,
    };
    if (system) body.system = options.json ? `${system}\n\nRespond with a single JSON object only.` : system;
    if (options.tools?.length) {
      body.tools = options.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    }

    const data = (await postJson(
      `${this.baseUrl.replace(/\/$/, '')}/v1/messages`,
      body,
      { 'x-api-key': this.apiKey, 'anthropic-version': '2023-06-01' },
      this.timeoutSec,
    )) as AnthropicResponse;
    const blocks = data.content ?? [];
    return {
      content: blocks
        .filter((b): b is Extract<Block, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .join(''),
      toolCalls: blocks
        .filter((b): b is Extract<Block, { type: 'tool_use' }> => b.type === 'tool_use')
        .map((b) => ({ id: b.id, name: b.name, arguments: b.input ?? {} })),
      usage: { inputTokens: data.usage?.input_tokens, outputTokens: data.usage?.output_tokens },
    };
  }
}
