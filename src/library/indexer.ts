import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { scanLibraries, loadPatternFromDir, type ScanIssue } from './scanner.js';
import type { LoadedPattern, PatternMeta } from './schema.js';
import { tokenize } from './search.js';

export const INDEX_VERSION = 1;

export interface IndexEntry {
  id: string;
  title: string;
  description: string;
  tags: string[];
  language: string;
  framework?: string;
  dependencies: string[];
  when_to_use: string[];
  when_not_to_use: string[];
  dir: string;
  files: string[];
  /** Pre-tokenized searchable fields. */
  terms: {
    id: string[];
    title: string[];
    tags: string[];
    body: string[];
  };
  hash: string;
}

export interface PatternIndex {
  version: number;
  builtAt: string;
  libraries: string[];
  entries: IndexEntry[];
  issues: ScanIssue[];
}

function hashPattern(p: LoadedPattern): string {
  const h = createHash('sha256');
  h.update(JSON.stringify(p.meta));
  for (const f of p.files) h.update(f.content);
  h.update(p.doc);
  return h.digest('hex').slice(0, 16);
}

export function toIndexEntry(p: LoadedPattern): IndexEntry {
  const m: PatternMeta = p.meta;
  return {
    id: m.id,
    title: m.title,
    description: m.description,
    tags: m.tags,
    language: m.language,
    framework: m.framework,
    dependencies: m.dependencies,
    when_to_use: m.when_to_use,
    when_not_to_use: m.when_not_to_use,
    dir: p.dir,
    files: m.files.map((f) => f.source),
    terms: {
      id: tokenize(m.id),
      title: tokenize(m.title),
      tags: m.tags.flatMap((t) => tokenize(t)),
      body: tokenize(
        [m.description, m.language, m.framework ?? '', ...m.when_to_use, ...m.dependencies, p.doc.slice(0, 4000)].join(' '),
      ),
    },
    hash: hashPattern(p),
  };
}

export async function buildIndex(libraries: string[], indexPath: string): Promise<PatternIndex> {
  const { patterns, issues } = await scanLibraries(libraries);
  const index: PatternIndex = {
    version: INDEX_VERSION,
    builtAt: new Date().toISOString(),
    libraries,
    entries: patterns.map(toIndexEntry).sort((a, b) => a.id.localeCompare(b.id)),
    issues,
  };
  await fs.mkdir(path.dirname(indexPath), { recursive: true });
  await fs.writeFile(indexPath, JSON.stringify(index, null, 2) + '\n', 'utf8');
  return index;
}

export async function readIndex(indexPath: string): Promise<PatternIndex | null> {
  try {
    const data = JSON.parse(await fs.readFile(indexPath, 'utf8')) as PatternIndex;
    if (data.version !== INDEX_VERSION) return null;
    return data;
  } catch {
    return null;
  }
}

/** Load the index, rebuilding it when missing, outdated, or built for other library folders. */
export async function loadOrBuildIndex(libraries: string[], indexPath: string): Promise<PatternIndex> {
  const existing = await readIndex(indexPath);
  if (existing && JSON.stringify(existing.libraries) === JSON.stringify(libraries)) return existing;
  return buildIndex(libraries, indexPath);
}

export async function loadPatternById(index: PatternIndex, id: string): Promise<LoadedPattern> {
  const entry = index.entries.find((e) => e.id === id);
  if (!entry) throw new Error(`Pattern "${id}" not found. Run \`patterncraft index\` or check the id.`);
  return loadPatternFromDir(entry.dir);
}
