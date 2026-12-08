import { LLMError, postJson, type ChatMessage, type ChatOptions, type ChatResponse, type LLMProvider } from './types.js';

interface OpenAIResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: Array<{ id: string; type: string; function: { name: string; arguments: string } }>;
    };
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/**
 * Any OpenAI-compatible Chat Completions endpoint: OpenAI, Azure-compatible
 * gateways, OpenRouter, Groq, LM Studio, vLLM, llama.cpp server, and also
 * Ollama's /v1 endpoint.
 */
export class OpenAICompatibleProvider implements LLMProvider {
  readonly name = 'openai';

  constructor(
    readonly model: string,
    private readonly baseUrl = 'https://api.openai.com/v1',
    private readonly apiKey: string | undefined,
    private readonly timeoutSec = 180,
    private readonly defaults: { temperature?: number; maxTokens?: number } = {},
  ) {}

  async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<ChatResponse> {
    const body: Record<string, unknown> = {
      model: this.model,
      temperature: options.temperature ?? this.defaults.temperature ?? 0.1,
      max_tokens: options.maxTokens ?? this.defaults.maxTokens ?? 4096,
      messages: messages.map((m) => {
        switch (m.role) {
          case 'tool':
            return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
          case 'assistant':
            return m.toolCalls?.length
              ? {
                  role: 'assistant',
                  content: m.content || null,
                  tool_calls: m.toolCalls.map((c) => ({
                    id: c.id,
                    type: 'function',
                    function: { name: c.name, arguments: JSON.stringify(c.arguments) },
                  })),
                }
              : { role: 'assistant', content: m.content };
          default:
            return { role: m.role, content: m.content };
        }
      }),
    };
    if (options.tools?.length) {
      body.tools = options.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
      body.tool_choice = 'auto';
    }
    if (options.json) body.response_format = { type: 'json_object' };

    const headers: Record<string, string> = {};
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    const data = (await postJson(`${this.baseUrl.replace(/\/$/, '')}/chat/completions`, body, headers, this.timeoutSec)) as OpenAIResponse;
    const message = data.choices?.[0]?.message;
    if (!message) throw new LLMError('OpenAI-compatible API returned no choices');
    return {
      content: message.content ?? '',
      toolCalls: (message.tool_calls ?? []).map((c) => ({
        id: c.id,
        name: c.function.name,
        arguments: parseArgs(c.function.arguments),
      })),
      usage: { inputTokens: data.usage?.prompt_tokens, outputTokens: data.usage?.completion_tokens },
    };
  }
}

function parseArgs(text: string): Record<string, unknown> {
  try {
    return JSON.parse(text || '{}') as Record<string, unknown>;
  } catch {
    return {};
  }
}
