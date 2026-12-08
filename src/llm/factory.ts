import type { LlmConfig } from '../config.js';
import { AnthropicProvider } from './anthropic.js';
import { OllamaProvider } from './ollama.js';
import { OpenAICompatibleProvider } from './openai.js';
import type { LLMProvider } from './types.js';

const DEFAULT_KEY_ENV: Record<LlmConfig['provider'], string | undefined> = {
  ollama: undefined,
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
};

export function createProvider(config: LlmConfig): LLMProvider {
  const keyEnv = config.apiKeyEnv ?? DEFAULT_KEY_ENV[config.provider];
  const apiKey = keyEnv ? process.env[keyEnv] : undefined;
  const defaults = { temperature: config.temperature, maxTokens: config.maxTokens };
  switch (config.provider) {
    case 'ollama':
      return new OllamaProvider(config.model, normalizeHost(config.baseUrl ?? process.env.OLLAMA_HOST ?? 'http://localhost:11434'), config.timeoutSec, defaults);
    case 'openai':
      return new OpenAICompatibleProvider(config.model, config.baseUrl ?? 'https://api.openai.com/v1', apiKey, config.timeoutSec, defaults);
    case 'anthropic':
      return new AnthropicProvider(config.model, config.baseUrl ?? 'https://api.anthropic.com', apiKey, config.timeoutSec, defaults);
  }
}

function normalizeHost(host: string): string {
  return /^https?:\/\//.test(host) ? host : `http://${host}`;
}
