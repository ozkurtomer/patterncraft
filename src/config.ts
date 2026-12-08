import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import { expandHome } from './util/text.js';

/**
 * Configuration is layered:
 *   defaults  <  ~/.patterncraft/config.yaml  <  environment variables  <  CLI flags
 */

export const LlmConfigSchema = z.object({
  provider: z.enum(['ollama', 'openai', 'anthropic']).default('ollama'),
  model: z.string().default('qwen2.5-coder:14b'),
  baseUrl: z.string().optional(),
  /** Name of the env var holding the API key (never store keys in the file). */
  apiKeyEnv: z.string().optional(),
  temperature: z.number().min(0).max(2).default(0.1),
  maxTokens: z.number().int().positive().default(4096),
  timeoutSec: z.number().int().positive().default(180),
});

export const AgentConfigSchema = z.object({
  maxIterations: z.number().int().min(1).max(50).default(8),
  maxFixAttempts: z.number().int().min(0).max(10).default(3),
  verifyTimeoutSec: z.number().int().positive().default(180),
});

export const ConfigSchema = z.object({
  library: z.array(z.string()).default([]),
  llm: LlmConfigSchema.default(LlmConfigSchema.parse({})),
  agent: AgentConfigSchema.default(AgentConfigSchema.parse({})),
});

export type LlmConfig = z.infer<typeof LlmConfigSchema>;
export type AgentConfig = z.infer<typeof AgentConfigSchema>;
export type PatterncraftConfig = z.infer<typeof ConfigSchema> & {
  home: string;
  indexPath: string;
  configPath: string;
};

export function patterncraftHome(): string {
  return path.resolve(expandHome(process.env.PATTERNCRAFT_HOME ?? path.join(os.homedir(), '.patterncraft')));
}

export function defaultConfigYaml(home: string): string {
  return `# patterncraft configuration
# Library folders to index. The first entry is where \`extract\` saves new patterns.
library:
  - ${path.join(home, 'library')}

llm:
  # ollama | openai | anthropic
  provider: ollama
  model: qwen2.5-coder:14b
  # baseUrl: http://localhost:11434          # ollama default
  # baseUrl: https://api.openai.com/v1       # any OpenAI-compatible server (LM Studio, vLLM, OpenRouter, Groq...)
  # baseUrl: https://api.anthropic.com       # anthropic default
  # apiKeyEnv: OPENAI_API_KEY                # name of the env var that holds the key
  temperature: 0.1
  maxTokens: 4096
  timeoutSec: 180

agent:
  maxIterations: 8      # hard cap on agent loop steps (LLM turns)
  maxFixAttempts: 3     # self-healing attempts after a failed verification
  verifyTimeoutSec: 180
`;
}

function envOverrides(): Record<string, unknown> {
  const llm: Record<string, unknown> = {};
  if (process.env.PATTERNCRAFT_PROVIDER) llm.provider = process.env.PATTERNCRAFT_PROVIDER;
  if (process.env.PATTERNCRAFT_MODEL) llm.model = process.env.PATTERNCRAFT_MODEL;
  if (process.env.PATTERNCRAFT_BASE_URL) llm.baseUrl = process.env.PATTERNCRAFT_BASE_URL;
  if (process.env.PATTERNCRAFT_API_KEY_ENV) llm.apiKeyEnv = process.env.PATTERNCRAFT_API_KEY_ENV;
  const out: Record<string, unknown> = {};
  if (Object.keys(llm).length > 0) out.llm = llm;
  if (process.env.PATTERNCRAFT_LIBRARY) {
    out.library = process.env.PATTERNCRAFT_LIBRARY.split(path.delimiter).filter(Boolean);
  }
  return out;
}

export interface ConfigOverrides {
  library?: string[];
  llm?: Partial<LlmConfig>;
  agent?: Partial<AgentConfig>;
}

export async function loadConfig(overrides: ConfigOverrides = {}): Promise<PatterncraftConfig> {
  const home = patterncraftHome();
  const configPath = path.join(home, 'config.yaml');
  let fileConfig: Record<string, unknown> = {};
  try {
    const raw = await fs.readFile(configPath, 'utf8');
    fileConfig = (YAML.parse(raw) as Record<string, unknown> | null) ?? {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error(`Could not read ${configPath}: ${(error as Error).message}`);
    }
  }

  const env = envOverrides();
  const merged = {
    library: overrides.library ?? (env.library as string[] | undefined) ?? fileConfig.library ?? [],
    llm: {
      ...((fileConfig.llm as object | undefined) ?? {}),
      ...((env.llm as object | undefined) ?? {}),
      ...stripUndefined(overrides.llm ?? {}),
    },
    agent: {
      ...((fileConfig.agent as object | undefined) ?? {}),
      ...stripUndefined(overrides.agent ?? {}),
    },
  };

  const parsed = ConfigSchema.safeParse(merged);
  if (!parsed.success) {
    throw new Error(`Invalid configuration: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  const library = (parsed.data.library.length > 0 ? parsed.data.library : [path.join(home, 'library')]).map((p) =>
    path.resolve(expandHome(p)),
  );

  return {
    ...parsed.data,
    library,
    home,
    configPath,
    indexPath: path.join(home, 'index.json'),
  };
}

function stripUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}
