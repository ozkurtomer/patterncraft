import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { PatternMetaSchema, type LoadedPattern } from './schema.js';
import { readTextIfExists } from '../util/fs.js';

export interface ScanIssue {
  dir: string;
  message: string;
}

export interface ScanResult {
  patterns: LoadedPattern[];
  issues: ScanIssue[];
}

/** Find every folder containing a meta.yaml (or meta.yml / meta.json), up to 4 levels deep. */
async function findPatternDirs(root: string, depth = 0): Promise<string[]> {
  if (depth > 4) return [];
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  if (entries.some((e) => e.isFile() && /^meta\.(ya?ml|json)$/.test(e.name))) return [root];
  const dirs: string[] = [];
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
      dirs.push(...(await findPatternDirs(path.join(root, entry.name), depth + 1)));
    }
  }
  return dirs;
}

export async function loadPatternFromDir(dir: string): Promise<LoadedPattern> {
  let raw: string | null = null;
  let metaFile = '';
  for (const name of ['meta.yaml', 'meta.yml', 'meta.json']) {
    raw = await readTextIfExists(path.join(dir, name));
    if (raw !== null) {
      metaFile = name;
      break;
    }
  }
  if (raw === null) throw new Error('missing meta.yaml');
  const data = metaFile.endsWith('.json') ? JSON.parse(raw) : YAML.parse(raw);
  const parsed = PatternMetaSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error(parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; '));
  }
  const meta = parsed.data;
  const files = [];
  for (const file of meta.files) {
    const abs = path.resolve(dir, file.source);
    if (!abs.startsWith(path.resolve(dir) + path.sep)) {
      throw new Error(`file source escapes pattern folder: ${file.source}`);
    }
    const content = await readTextIfExists(abs);
    if (content === null) throw new Error(`template file not found: ${file.source}`);
    files.push({ ...file, content });
  }
  const doc = (await readTextIfExists(path.join(dir, 'README.md'))) ?? '';
  return { meta, dir, doc, files };
}

export async function scanLibraries(libraryDirs: string[]): Promise<ScanResult> {
  const patterns: LoadedPattern[] = [];
  const issues: ScanIssue[] = [];
  const seen = new Map<string, string>();
  for (const lib of libraryDirs) {
    for (const dir of await findPatternDirs(lib)) {
      try {
        const pattern = await loadPatternFromDir(dir);
        const previous = seen.get(pattern.meta.id);
        if (previous) {
          issues.push({ dir, message: `duplicate id "${pattern.meta.id}" (already defined in ${previous}); skipped` });
          continue;
        }
        seen.set(pattern.meta.id, dir);
        patterns.push(pattern);
      } catch (error) {
        issues.push({ dir, message: (error as Error).message });
      }
    }
  }
  return { patterns, issues };
}
