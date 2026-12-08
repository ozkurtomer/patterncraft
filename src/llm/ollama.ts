import { LLMError, newToolCallId, postJson, type ChatMessage, type ChatOptions, type ChatResponse, type LLMProvider } from './types.js';

interface OllamaChatResponse {
  message?: {
    content?: string;
    tool_calls?: Array<{ function: { name: string; arguments: Record<string, unknown> | string } }>;
  };
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
}

/** Local models through Ollama (`ollama pull qwen2.5-coder:14b`). */
export class OllamaProvider implements LLMProvider {
  readonly name = 'ollama';

  constructor(
    readonly model: string,
    private readonly baseUrl = 'http://localhost:11434',
    private readonly timeoutSec = 180,
    private readonly defaults: { temperature?: number; maxTokens?: number } = {},
  ) {}

  async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<ChatResponse> {
    const body: Record<string, unknown> = {
      model: this.model,
      stream: false,
      messages: messages.map((m) => {
        if (m.role === 'tool') return { role: 'tool', content: m.content, tool_name: m.name };
        if (m.role === 'assistant' && m.toolCalls?.length) {
          return {
            role: 'assistant',
            content: m.content,
            tool_calls: m.toolCalls.map((c) => ({ function: { name: c.name, arguments: c.arguments } })),
          };
        }
        return { role: m.role, content: m.content };
      }),
      options: {
        temperature: options.temperature ?? this.defaults.temperature ?? 0.1,
        num_predict: options.maxTokens ?? this.defaults.maxTokens ?? 4096,
        num_ctx: 16384,
      },
    };
    if (options.tools?.length) {
      body.tools = options.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
    }
    if (options.json) body.format = 'json';

    const data = (await postJson(`${this.baseUrl.replace(/\/$/, '')}/api/chat`, body, {}, this.timeoutSec)) as OllamaChatResponse;
    if (data.error) throw new LLMError(`Ollama: ${data.error}`);
    return {
      content: data.message?.content ?? '',
      toolCalls: (data.message?.tool_calls ?? []).map((c) => ({
        id: newToolCallId(),
        name: c.function.name,
        arguments: typeof c.function.arguments === 'string' ? safeParse(c.function.arguments) : c.function.arguments,
      })),
      usage: { inputTokens: data.prompt_eval_count, outputTokens: data.eval_count },
    };
  }
}

function safeParse(text: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return {};
  }
}
