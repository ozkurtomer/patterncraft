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
    const json = candidate.slice(start, end + 1);
    for (const text of [json, () => repairJsonStrings(json)]) {
      const obj = tryParseObject(typeof text === 'function' ? text() : text);
      if (!obj) continue;
      const name = (obj.tool ?? obj.name ?? obj.function) as string | undefined;
      const args = (obj.arguments ?? obj.args ?? obj.parameters ?? {}) as Record<string, unknown>;
      if (name && toolNames.includes(name) && typeof args === 'object' && args !== null) {
        return { id: newToolCallId(), name, arguments: args };
      }
    }
  }
  return undefined;
}

function tryParseObject(text: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Best-effort repair of the most common mistake small local models make when they emit a tool
 * call as text: source code inside a JSON string with unescaped double quotes or raw newlines,
 * e.g. {"content": "var s = $"HTTP {code}";"}. A quote only closes a string when what follows
 * fits the surrounding structure (a key's ':', or ',' + next key / '}' for an object value,
 * ',' / ']' for an array item); any other quote is escaped. Used only after a strict parse failed.
 */
export function repairJsonStrings(input: string): string {
  const stack: Array<'{' | '['> = [];
  let out = '';
  let inString = false;
  let isKey = false;
  let expectKey = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (!inString) {
      if (ch === '{') {
        stack.push('{');
        expectKey = true;
      } else if (ch === '[') {
        stack.push('[');
      } else if (ch === '}' || ch === ']') {
        stack.pop();
      } else if (ch === ',') {
        expectKey = stack.at(-1) === '{';
      } else if (ch === ':') {
        expectKey = false;
      } else if (ch === '"') {
        inString = true;
        isKey = expectKey && stack.at(-1) === '{';
      }
      out += ch;
      continue;
    }
    if (ch === '\\') {
      out += ch + (input[i + 1] ?? '');
      i += 1;
      continue;
    }
    if (ch === '"') {
      const rest = input.slice(i + 1);
      const closes = isKey
        ? /^\s*:/.test(rest)
        : stack.at(-1) === '['
          ? /^\s*[,\]]/.test(rest)
          : /^\s*(,\s*"[^"\\\n]{1,64}"\s*:|\}[\s}\]]*(,|$))/.test(rest);
      if (closes) {
        inString = false;
        out += ch;
      } else {
        out += '\\"';
      }
      continue;
    }
    if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else out += ch;
  }
  return out;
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
