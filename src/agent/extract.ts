import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import type { PatterncraftConfig } from '../config.js';
import { buildIndex } from '../library/indexer.js';
import { PatternMetaSchema, PlaceholderSchema, type PatternMeta } from '../library/schema.js';
import { findPlaceholders } from '../library/template.js';
import type { ChatMessage, LLMProvider } from '../llm/types.js';
import { Logger } from '../logger.js';
import { PathGuard } from '../safety/paths.js';
import { exists, writeTextEnsuringDir } from '../util/fs.js';
import { extractJsonObject, parseLineRange, slugify } from '../util/text.js';
import { EXTRACT_SYSTEM_PROMPT } from './prompts.js';

/**
 * Pattern Extractor: project code → generic, reusable library pattern.
 * Secrets are redacted locally BEFORE anything is sent to a model.
 */

const LANG_BY_EXT: Record<string, string> = {
  '.cs': 'csharp',
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.py': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.swift': 'swift',
  '.java': 'java',
  '.kt': 'kotlin',
};

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '{{PRIVATE_KEY}}'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '{{AWS_ACCESS_KEY_ID}}'],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/g, '{{API_KEY}}'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, '{{GITHUB_TOKEN}}'],
  [/\bxox[abpr]-[A-Za-z0-9-]{10,}\b/g, '{{SLACK_TOKEN}}'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '{{JWT}}'],
  [/((?:password|passwd|pwd|secret|api[_-]?key|token|connectionstring)\s*[:=]\s*)(["'])(?!\{\{)[^"'\n]{4,}\2/gi, '$1$2{{SECRET}}$2'],
  [/(Password|Pwd)=[^;"'\n]+/g, '$1={{DB_PASSWORD}}'],
];

export function redactSecrets(code: string): { code: string; redactions: number } {
  let redactions = 0;
  let out = code;
  for (const [re, replacement] of SECRET_PATTERNS) {
    out = out.replace(re, (...args) => {
      redactions++;
      const match = args[0] as string;
      return match.replace(new RegExp(re.source, re.flags.replace('g', '')), replacement);
    });
  }
  return { code: out, redactions };
}

const ExtractionSchema = z.object({
  meta: PatternMetaSchema.omit({ files: true }).extend({
    placeholders: z.array(PlaceholderSchema).default([]),
  }),
  files: z
    .array(z.object({ name: z.string().min(1), target: z.string().min(1), content: z.string().min(1) }))
    .min(1),
  readme: z.string().default(''),
});
type Extraction = z.infer<typeof ExtractionSchema>;

export interface ExtractRequest {
  file: string;
  lines?: string;
  id?: string;
  title?: string;
  tags?: string[];
  /** Library folder to save into; defaults to the first configured library. */
  library?: string;
  dryRun?: boolean;
  force?: boolean;
}

export interface ExtractResult {
  id: string;
  dir: string;
  saved: boolean;
  meta: PatternMeta;
  files: Array<{ path: string; content: string }>;
  readme: string;
  redactions: number;
  mode: 'llm' | 'heuristic';
}

/** No-LLM generalisation: namespace, URLs, hosts, e-mails and secrets become placeholders. */
export function heuristicExtraction(source: string, fileName: string, language: string, id: string, title: string, tags: string[]): Extraction {
  let code = source;
  const placeholders: Array<z.infer<typeof PlaceholderSchema>> = [];
  const add = (name: string, description: string, def: string) => {
    if (!placeholders.some((p) => p.name === name)) placeholders.push({ name, description, default: def });
  };

  if (language === 'csharp') {
    code = code.replace(/^namespace\s+([\w.]+)\s*;/m, () => 'namespace {{NAMESPACE}};');
    code = code.replace(/^namespace\s+([\w.]+)\s*$/m, () => 'namespace {{NAMESPACE}}');
  }
  let urlCount = 0;
  code = code.replace(/(["'`])(https?:\/\/[^"'`\s]+)\1/g, (_m, q: string, url: string) => {
    urlCount++;
    const name = urlCount === 1 ? 'BASE_URL' : `URL_${urlCount}`;
    add(name, `URL used by the pattern (was ${new URL(url).host})`, 'https://example.com');
    return `${q}{{${name}}}${q}`;
  });
  code = code.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, () => {
    add('CONTACT_EMAIL', 'E-mail address', 'dev@example.com');
    return '{{CONTACT_EMAIL}}';
  });
  for (const name of findPlaceholders(code)) {
    if (name === 'NAMESPACE') continue;
    add(name, `Value for ${name}`, name === 'SECRET' || name.endsWith('_KEY') || name.endsWith('TOKEN') ? 'change-me' : name.toLowerCase());
  }

  const symbols = [...new Set([...code.matchAll(/\b(?:class|interface|record|function|const|enum)\s+([A-Za-z_]\w*)/g)].map((m) => m[1]!))];
  return {
    meta: {
      id,
      title,
      version: '1.0.0',
      description: `Extracted from ${fileName}. Public symbols: ${symbols.slice(0, 6).join(', ') || 'n/a'}.`,
      tags: tags.length ? tags : [language, ...symbols.slice(0, 3).map((s) => s.toLowerCase())],
      language,
      framework: undefined,
      dependencies: [],
      when_to_use: [`You need ${title.toLowerCase()} in another project.`],
      when_not_to_use: [],
      placeholders,
      adaptation_notes: ['Generated without an LLM: review names and project-specific logic before reuse.'],
    },
    files: [{ name: fileName, target: fileName, content: code }],
    readme: `# ${title}\n\nExtracted from \`${fileName}\`.\n\n## Placeholders\n\n${
      placeholders.map((p) => `- \`{{${p.name}}}\`: ${p.description}`).join('\n') || 'None.'
    }\n`,
  };
}

async function llmExtraction(provider: LLMProvider, source: string, fileName: string, language: string, request: ExtractRequest, logger: Logger): Promise<Extraction> {
  const messages: ChatMessage[] = [
    { role: 'system', content: EXTRACT_SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        `Source file: ${fileName} (language: ${language})`,
        request.id ? `Use id: ${request.id}` : '',
        request.title ? `Use title: ${request.title}` : '',
        request.tags?.length ? `Include tags: ${request.tags.join(', ')}` : '',
        '```',
        source,
        '```',
      ]
        .filter(Boolean)
        .join('\n'),
    },
  ];
  let lastError = '';
  for (let attempt = 1; attempt <= 3; attempt++) {
    logger.step(attempt, 3, 'generalise with LLM', attempt > 1 ? 'repairing invalid JSON' : '');
    const response = await provider.chat(messages, { json: true, temperature: 0.1 });
    try {
      const parsed = ExtractionSchema.safeParse(extractJsonObject(response.content));
      if (parsed.success) return parsed.data;
      lastError = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    } catch (error) {
      lastError = (error as Error).message;
    }
    messages.push({ role: 'assistant', content: response.content });
    messages.push({ role: 'user', content: `Your JSON was invalid: ${lastError}. Answer again with ONE valid JSON object in the required shape.` });
  }
  throw new Error(`Model did not return a valid pattern after 3 attempts: ${lastError}`);
}

export async function extractPattern(
  config: PatterncraftConfig,
  provider: LLMProvider | undefined,
  request: ExtractRequest,
  logger = new Logger(),
): Promise<ExtractResult> {
  const filePath = path.resolve(request.file);
  const raw = await fs.readFile(filePath, 'utf8');
  const range = parseLineRange(request.lines);
  const selected = range ? raw.split('\n').slice(range.start - 1, range.end).join('\n') : raw;
  const { code, redactions } = redactSecrets(selected);
  if (redactions > 0) logger.warn(`redacted ${redactions} secret-looking value(s) before processing`);

  const fileName = path.basename(filePath);
  const language = LANG_BY_EXT[path.extname(filePath)] ?? (path.extname(filePath).slice(1) || 'text');
  const baseName = path.basename(filePath, path.extname(filePath));
  const fallbackId = request.id ?? slugify(baseName.replace(/([a-z0-9])([A-Z])/g, '$1-$2'));
  const fallbackTitle = request.title ?? baseName.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_.]/g, ' ');

  let extraction: Extraction;
  let mode: ExtractResult['mode'];
  if (provider) {
    extraction = await llmExtraction(provider, code, fileName, language, request, logger);
    mode = 'llm';
  } else {
    logger.step(1, 1, 'generalise heuristically (no LLM configured)');
    extraction = heuristicExtraction(code, fileName, language, fallbackId, fallbackTitle, request.tags ?? []);
    mode = 'heuristic';
  }

  // Normalise and secure the result regardless of who produced it.
  const id = slugify(request.id ?? extraction.meta.id) || fallbackId;
  const files = extraction.files.map((f) => {
    const name = path.basename(f.name).replace(/[^\w.-]/g, '_');
    return { name, target: f.target.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\.\.\//g, ''), content: redactSecrets(f.content).code };
  });
  const declared = new Set(extraction.meta.placeholders.map((p) => p.name));
  const placeholders = [...extraction.meta.placeholders];
  for (const f of files) {
    for (const name of findPlaceholders(f.content + f.target)) {
      if (!declared.has(name) && !['NAMESPACE', 'ROOT_NAMESPACE', 'PROJECT_NAME'].includes(name)) {
        placeholders.push({ name, description: `Value for ${name}`, default: undefined });
        declared.add(name);
      }
    }
  }
  const meta = PatternMetaSchema.parse({
    ...extraction.meta,
    id,
    title: request.title ?? extraction.meta.title,
    tags: [...new Set([...(extraction.meta.tags ?? []), ...(request.tags ?? [])])],
    language: extraction.meta.language || language,
    placeholders,
    files: files.map((f) => ({ source: `files/${f.name}`, target: f.target })),
  });

  const library = path.resolve(request.library ?? config.library[0]!);
  const dir = path.join(library, id);
  const result: ExtractResult = {
    id,
    dir,
    saved: false,
    meta,
    files: files.map((f) => ({ path: `files/${f.name}`, content: f.content })),
    readme: extraction.readme,
    redactions,
    mode,
  };
  if (request.dryRun) return result;

  if ((await exists(dir)) && !request.force) {
    throw new Error(`Pattern "${id}" already exists at ${dir}. Use --force to overwrite or --id to choose another id.`);
  }
  await fs.mkdir(library, { recursive: true });
  const guard = new PathGuard(library);
  await writeTextEnsuringDir(await guard.resolveForWrite(`${id}/meta.yaml`), YAML.stringify(meta, { lineWidth: 0 }));
  await writeTextEnsuringDir(await guard.resolveForWrite(`${id}/README.md`), extraction.readme || `# ${meta.title}\n\n${meta.description}\n`);
  for (const f of files) {
    await writeTextEnsuringDir(await guard.resolveForWrite(`${id}/files/${f.name}`), f.content);
  }
  await buildIndex(config.library, config.indexPath);
  logger.success(`saved pattern ${id} → ${dir}`);
  return { ...result, saved: true };
}

/** Save a pattern supplied whole (used by the MCP `save_pattern` tool when Claude does the generalisation). */
export async function savePattern(
  config: PatterncraftConfig,
  input: { meta: Record<string, unknown>; files: Array<{ name: string; target: string; content: string }>; readme?: string; force?: boolean; library?: string },
): Promise<{ id: string; dir: string }> {
  const files = input.files.map((f) => ({
    name: path.basename(f.name).replace(/[^\w.-]/g, '_'),
    target: f.target.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\.\.\//g, ''),
    content: redactSecrets(f.content).code,
  }));
  const meta = PatternMetaSchema.parse({ ...input.meta, files: files.map((f) => ({ source: `files/${f.name}`, target: f.target })) });
  const library = path.resolve(input.library ?? config.library[0]!);
  const dir = path.join(library, meta.id);
  if ((await exists(dir)) && !input.force) throw new Error(`Pattern "${meta.id}" already exists. Pass force: true to overwrite.`);
  await fs.mkdir(library, { recursive: true });
  const guard = new PathGuard(library);
  await writeTextEnsuringDir(await guard.resolveForWrite(`${meta.id}/meta.yaml`), YAML.stringify(meta, { lineWidth: 0 }));
  await writeTextEnsuringDir(await guard.resolveForWrite(`${meta.id}/README.md`), input.readme ?? `# ${meta.title}\n\n${meta.description}\n`);
  for (const f of files) await writeTextEnsuringDir(await guard.resolveForWrite(`${meta.id}/files/${f.name}`), f.content);
  await buildIndex(config.library, config.indexPath);
  return { id: meta.id, dir };
}
