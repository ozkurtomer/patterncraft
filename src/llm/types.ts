/**
 * Provider-agnostic chat + tool-calling types. Each provider maps these to
 * its own wire format (Ollama /api/chat, OpenAI /chat/completions,
 * Anthropic /v1/messages).
 */

export type JsonSchema = Record<string, unknown>;

export interface ToolSpec {
  name: string;
  description: string;
  parameters: JsonSchema;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string };

export interface ChatOptions {
  tools?: ToolSpec[];
  temperature?: number;
  maxTokens?: number;
  /** Ask the model for a single JSON object (used by the extractor). */
  json?: boolean;
}

export interface ChatResponse {
  content: string;
  toolCalls: ToolCall[];
  usage?: { inputTokens?: number; outputTokens?: number };
}

export interface LLMProvider {
  readonly name: string;
  readonly model: string;
  chat(messages: ChatMessage[], options?: ChatOptions): Promise<ChatResponse>;
}

export class LLMError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'LLMError';
  }
}

let counter = 0;
export function newToolCallId(): string {
  counter += 1;
  return `call_${Date.now().toString(36)}_${counter}`;
}

/**
 * Fallback for models without native tool calling: accept a JSON object like
 * {"tool": "name", "arguments": {...}} (or {"name": ..., "arguments": ...})
 * in the plain-text answer.
 */
export function parseTextToolCall(content: string, toolNames: string[]): ToolCall | undefined {
  const candidates = [/```(?:json)?\s*([\s\S]*?)```/i.exec(content)?.[1], content];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start === -1 || end <= start) continue;
    try {
      const obj = JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
      const name = (obj.tool ?? obj.name ?? obj.function) as string | undefined;
      const args = (obj.arguments ?? obj.args ?? obj.parameters ?? {}) as Record<string, unknown>;
      if (name && toolNames.includes(name) && typeof args === 'object') {
        return { id: newToolCallId(), name, arguments: args };
      }
    } catch {
      // not JSON
    }
  }
  return undefined;
}

export async function postJson(url: string, body: unknown, headers: Record<string, string>, timeoutSec: number): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutSec * 1000),
    });
  } catch (error) {
    throw new LLMError(`Request to ${url} failed: ${(error as Error).message}`);
  }
  const text = await response.text();
  if (!response.ok) {
    throw new LLMError(`${url} returned HTTP ${response.status}: ${text.slice(0, 500)}`, response.status);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new LLMError(`${url} returned invalid JSON: ${text.slice(0, 200)}`);
  }
}
