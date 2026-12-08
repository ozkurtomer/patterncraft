import { promises as fs } from 'node:fs';
import path from 'node:path';
import { exists, readTextIfExists, walkFiles } from '../util/fs.js';
import { expandQuery, tokenize } from '../library/search.js';

/**
 * Target-project discovery ("Step 1: Keşif"). Produces a compact profile the
 * agent can reason about: stacks, manifests, style conventions, the namespace
 * a new file should use, similar existing files and the verification command.
 */

export type StackKind = 'dotnet' | 'node' | 'python' | 'go' | 'rust' | 'swift';

export interface DotnetProject {
  csproj: string;
  sdk: string;
  rootNamespace: string;
  targetFramework?: string;
  packages: string[];
  projectReferences: string[];
  nullable?: string;
}

export interface NodeProject {
  packageJson: string;
  name?: string;
  moduleType: 'esm' | 'commonjs';
  frameworks: string[];
  dependencies: string[];
  devDependencies: string[];
  scripts: Record<string, string>;
}

export interface StyleProfile {
  indent: string;
  quotes?: 'single' | 'double';
  semicolons?: boolean;
  /** C#: `namespace X;` vs `namespace X { }` */
  fileScopedNamespaces?: boolean;
  primaryConstructors?: boolean;
  /** Natural language used for identifiers/comments, e.g. "tr" for Turkish codebases. */
  identifierLanguage: 'en' | 'tr' | 'mixed';
  logging: string[];
  errorHandling: string[];
  testFrameworks: string[];
}

export interface ProjectProfile {
  root: string;
  focusDir: string;
  stacks: StackKind[];
  manifests: string[];
  dotnet?: DotnetProject;
  node?: NodeProject;
  languages: Record<string, number>;
  tree: string[];
  style: StyleProfile;
  /** Namespace (C#) or module path a new file in focusDir should use. */
  suggestedNamespace?: string;
  similarFiles: Array<{ path: string; score: number; preview: string }>;
  verifyCommand?: string;
  notes: string[];
}

const MANIFEST_NAMES = [
  'package.json',
  'tsconfig.json',
  'angular.json',
  'app.json',
  'pyproject.toml',
  'requirements.txt',
  'go.mod',
  'Cargo.toml',
  'Package.swift',
  'composer.json',
];
const MANIFEST_EXT = ['.csproj', '.sln', '.slnx', '.fsproj'];

async function listDir(dir: string): Promise<string[]> {
  try {
    return await fs.readdir(dir);
  } catch {
    return [];
  }
}

function isManifest(name: string): boolean {
  return MANIFEST_NAMES.includes(name) || MANIFEST_EXT.some((ext) => name.endsWith(ext));
}

/**
 * Root detection, walking up from `start`:
 *   1. nearest directory with .git
 *   2. otherwise the highest directory holding a .sln/.slnx (multi-project .NET solution)
 *   3. otherwise the nearest directory holding any manifest
 *   4. otherwise `start` itself
 */
export async function findProjectRoot(start: string): Promise<string> {
  const from = path.resolve(start);
  let dir = (await exists(from)) && (await fs.stat(from)).isFile() ? path.dirname(from) : from;
  const home = process.env.HOME ? path.resolve(process.env.HOME) : undefined;
  let nearestManifest: string | undefined;
  let highestSolution: string | undefined;
  for (;;) {
    const names = await listDir(dir);
    if (names.includes('.git')) return dir;
    if (!nearestManifest && names.some(isManifest)) nearestManifest = dir;
    if (names.some((n) => n.endsWith('.sln') || n.endsWith('.slnx'))) highestSolution = dir;
    const parent = path.dirname(dir);
    if (parent === dir || dir === home) break;
    dir = parent;
  }
  return highestSolution ?? nearestManifest ?? from;
}

/** Nearest file matching `predicate`, walking up from `start` but never above `root`. */
async function findUp(start: string, root: string, predicate: (name: string) => boolean): Promise<string | undefined> {
  let dir = path.resolve(start);
  const stop = path.resolve(root);
  for (;;) {
    const match = (await listDir(dir)).find(predicate);
    if (match) return path.join(dir, match);
    if (dir === stop) return undefined;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    const rel = path.relative(stop, parent);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
    dir = parent;
  }
}

function xmlValue(xml: string, tag: string): string | undefined {
  const m = new RegExp(`<${tag}>([^<]+)</${tag}>`).exec(xml);
  return m?.[1]?.trim();
}

async function readDotnetProject(csprojPath: string): Promise<DotnetProject> {
  const xml = (await readTextIfExists(csprojPath)) ?? '';
  const packages = [...xml.matchAll(/<PackageReference\s+Include="([^"]+)"/g)].map((m) => m[1]!);
  const projectReferences = [...xml.matchAll(/<ProjectReference\s+Include="([^"]+)"/g)].map((m) =>
    path.basename(m[1]!.replace(/\\/g, '/'), path.extname(m[1]!)),
  );
  return {
    csproj: csprojPath,
    sdk: /<Project\s+Sdk="([^"]+)"/.exec(xml)?.[1] ?? 'Microsoft.NET.Sdk',
    rootNamespace: xmlValue(xml, 'RootNamespace') ?? path.basename(csprojPath, path.extname(csprojPath)),
    targetFramework: xmlValue(xml, 'TargetFramework') ?? xmlValue(xml, 'TargetFrameworks'),
    nullable: xmlValue(xml, 'Nullable'),
    packages,
    projectReferences,
  };
}

const NODE_FRAMEWORKS: Array<[string, string]> = [
  ['@angular/core', 'angular'],
  ['@ionic/angular', 'ionic'],
  ['@capacitor/core', 'capacitor'],
  ['expo', 'expo'],
  ['react-native', 'react-native'],
  ['next', 'nextjs'],
  ['react', 'react'],
  ['vue', 'vue'],
  ['svelte', 'svelte'],
  ['@nestjs/core', 'nestjs'],
  ['express', 'express'],
  ['fastify', 'fastify'],
  ['hono', 'hono'],
  ['wrangler', 'cloudflare-workers'],
  ['@supabase/supabase-js', 'supabase'],
];

async function readNodeProject(packageJsonPath: string): Promise<NodeProject> {
  const pkg = JSON.parse((await readTextIfExists(packageJsonPath)) ?? '{}') as {
    name?: string;
    type?: string;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    scripts?: Record<string, string>;
  };
  const deps = Object.keys(pkg.dependencies ?? {});
  const devDeps = Object.keys(pkg.devDependencies ?? {});
  const all = new Set([...deps, ...devDeps]);
  return {
    packageJson: packageJsonPath,
    name: pkg.name,
    moduleType: pkg.type === 'module' ? 'esm' : 'commonjs',
    frameworks: NODE_FRAMEWORKS.filter(([dep]) => all.has(dep)).map(([, name]) => name),
    dependencies: deps,
    devDependencies: devDeps,
    scripts: pkg.scripts ?? {},
  };
}

const EXT_LANG: Record<string, string> = {
  '.cs': 'csharp',
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.jsx': 'javascript',
  '.py': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.swift': 'swift',
  '.java': 'java',
  '.kt': 'kotlin',
  '.php': 'php',
  '.html': 'html',
  '.scss': 'scss',
  '.css': 'css',
  '.sql': 'sql',
};

const TURKISH_WORDS = [
  'hata', 'kullanici', 'servis', 'istek', 'yanit', 'kayit', 'liste', 'ekle', 'sil', 'guncelle', 'getir',
  'mesaj', 'ayar', 'dogrulama', 'yetki', 'bulunamadi', 'zaman', 'tarih', 'sayfa', 'urun', 'siparis', 'yonetim',
];

async function sampleFiles(root: string, files: string[], exts: string[], max: number): Promise<Array<{ path: string; text: string }>> {
  const picked = files.filter((f) => exts.includes(path.extname(f))).slice(0, max);
  const out = [];
  for (const rel of picked) {
    const text = await readTextIfExists(path.join(root, rel));
    if (text !== null) out.push({ path: rel, text: text.slice(0, 20_000) });
  }
  return out;
}

async function editorconfigIndent(root: string, ext: string): Promise<string | undefined> {
  const text = await readTextIfExists(path.join(root, '.editorconfig'));
  if (!text) return undefined;
  let current: string | null = null;
  let generic: string | undefined;
  let specific: string | undefined;
  let style = 'space';
  for (const line of text.split('\n')) {
    const section = /^\s*\[(.+)\]\s*$/.exec(line);
    if (section) {
      current = section[1]!;
      continue;
    }
    const kv = /^\s*(indent_style|indent_size)\s*=\s*(\S+)/.exec(line);
    if (!kv || current === null) continue;
    if (kv[1] === 'indent_style') style = kv[2]!;
    if (kv[1] === 'indent_size') {
      if (current === '*') generic = kv[2];
      else if (current.includes(ext.replace('.', ''))) specific = kv[2];
    }
  }
  if (style === 'tab') return 'tab';
  const size = specific ?? generic;
  return size ? `${size} spaces` : undefined;
}

function detectIndent(samples: Array<{ text: string }>): string {
  let tabs = 0;
  const sizes = new Map<number, number>();
  for (const { text } of samples) {
    for (const line of text.split('\n').slice(0, 300)) {
      if (line.startsWith('\t')) tabs++;
      const m = /^( +)\S/.exec(line);
      if (m) {
        const n = m[1]!.length;
        for (const size of [2, 4]) if (n % size === 0) sizes.set(size, (sizes.get(size) ?? 0) + 1);
      }
    }
  }
  if (tabs > (sizes.get(2) ?? 0)) return 'tab';
  const four = sizes.get(4) ?? 0;
  const two = sizes.get(2) ?? 0;
  if (two === 0 && four === 0) return '4 spaces';
  return four >= two * 0.8 ? '4 spaces' : '2 spaces';
}

function detectStyle(samples: Array<{ path: string; text: string }>, profile: Pick<ProjectProfile, 'dotnet' | 'node'>): StyleProfile {
  const all = samples.map((s) => s.text).join('\n');
  const ts = samples.filter((s) => /\.(ts|tsx|js|mjs)$/.test(s.path)).map((s) => s.text).join('\n');
  const cs = samples.filter((s) => s.path.endsWith('.cs')).map((s) => s.text).join('\n');

  const style: StyleProfile = {
    indent: detectIndent(samples),
    identifierLanguage: 'en',
    logging: [],
    errorHandling: [],
    testFrameworks: [],
  };

  if (ts) {
    const single = (ts.match(/'[^'\n]*'/g) ?? []).length;
    const double = (ts.match(/"[^"\n]*"/g) ?? []).length;
    style.quotes = single >= double ? 'single' : 'double';
    const lines = ts.split('\n').filter((l) => /\S/.test(l) && !/^\s*(\/\/|\*|\/\*)/.test(l));
    const withSemi = lines.filter((l) => /;\s*$/.test(l)).length;
    style.semicolons = withSemi > lines.length * 0.15;
  }

  if (cs) {
    const fileScoped = (cs.match(/^namespace\s+[\w.]+\s*;/gm) ?? []).length;
    const blockScoped = (cs.match(/^namespace\s+[\w.]+\s*\{?\s*$/gm) ?? []).length;
    style.fileScopedNamespaces = fileScoped >= blockScoped;
    style.primaryConstructors = /\b(class|record)\s+\w+\s*\([^)]*\w+\s+\w+[^)]*\)\s*(:|\{|$)/m.test(cs);
  }

  // Identifier language: count Turkish characters and common Turkish domain words in identifiers/comments.
  const turkishChars = (all.match(/[çğıöşüÇĞİÖŞÜ]/g) ?? []).length;
  const lower = all.toLowerCase();
  const turkishWordHits = TURKISH_WORDS.reduce((sum, w) => sum + (lower.match(new RegExp(`\\b${w}|${w}(?=[A-Z_])`, 'g'))?.length ?? 0), 0);
  const identifierHits = TURKISH_WORDS.reduce(
    (sum, w) => sum + (all.match(new RegExp(w.charAt(0).toUpperCase() + w.slice(1), 'g'))?.length ?? 0),
    0,
  );
  const signal = turkishChars + turkishWordHits + identifierHits * 2;
  if (signal > 40) style.identifierLanguage = 'tr';
  else if (signal > 10) style.identifierLanguage = 'mixed';

  const logging = new Set<string>();
  if (/ILogger<|ILogger\b/.test(cs)) logging.add('Microsoft.Extensions.Logging (ILogger<T>)');
  if (/Serilog/.test(all) || profile.dotnet?.packages.some((p) => p.startsWith('Serilog'))) logging.add('Serilog');
  if (/\bpino\b/.test(ts) || profile.node?.dependencies.includes('pino')) logging.add('pino');
  if (/\bwinston\b/.test(ts) || profile.node?.dependencies.includes('winston')) logging.add('winston');
  if (/console\.(log|error|warn)/.test(ts)) logging.add('console');
  style.logging = [...logging];

  const errors = new Set<string>();
  if (/ProblemDetails/.test(cs)) errors.add('ASP.NET ProblemDetails');
  if (/IExceptionHandler/.test(cs)) errors.add('IExceptionHandler');
  const customExceptions = [...new Set([...cs.matchAll(/class\s+(\w+(?:Exception|Hatasi|Error))\b/g)].map((m) => m[1]!))];
  if (customExceptions.length > 0) errors.add(`custom exceptions: ${customExceptions.slice(0, 8).join(', ')}`);
  if (/HttpErrorResponse/.test(ts)) errors.add('Angular HttpErrorResponse');
  if (/catchError\(/.test(ts)) errors.add('rxjs catchError');
  style.errorHandling = [...errors];

  const tests = new Set<string>();
  const nodeAll = [...(profile.node?.dependencies ?? []), ...(profile.node?.devDependencies ?? [])];
  for (const t of ['vitest', 'jest', 'mocha', 'jasmine-core', 'karma', '@playwright/test', 'cypress']) {
    if (nodeAll.includes(t)) tests.add(t);
  }
  for (const t of ['xunit', 'NUnit', 'MSTest.TestFramework']) {
    if (profile.dotnet?.packages.some((p) => p.toLowerCase() === t.toLowerCase())) tests.add(t);
  }
  style.testFrameworks = [...tests];
  return style;
}

/** Namespace for a C# file in `dir`: RootNamespace + folder path relative to the .csproj. */
export function namespaceFor(dotnet: DotnetProject, dir: string): string {
  const projectDir = path.dirname(dotnet.csproj);
  const rel = path.relative(projectDir, dir);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return dotnet.rootNamespace;
  const segments = rel
    .split(path.sep)
    .filter(Boolean)
    .map((s) => s.replace(/[^A-Za-z0-9_]/g, '_').replace(/^(\d)/, '_$1'));
  return [dotnet.rootNamespace, ...segments].join('.');
}

export async function detectVerifyCommand(root: string, focusDir: string): Promise<string | undefined> {
  const override = await readTextIfExists(path.join(root, '.patterncraft.yaml'));
  if (override) {
    const m = /^verify:\s*(.+)$/m.exec(override);
    if (m) return m[1]!.trim().replace(/^["']|["']$/g, '');
  }
  const csproj = await findUp(focusDir, root, (n) => n.endsWith('.csproj'));
  if (csproj) return `dotnet build "${path.relative(root, csproj) || path.basename(csproj)}" -nologo -v q`;
  const sln = await findUp(focusDir, root, (n) => n.endsWith('.slnx') || n.endsWith('.sln'));
  if (sln) return `dotnet build "${path.relative(root, sln)}" -nologo -v q`;

  const pkgPath = await findUp(focusDir, root, (n) => n === 'package.json');
  if (pkgPath) {
    const pkgDir = path.dirname(pkgPath);
    const relDir = path.relative(root, pkgDir);
    const prefix = relDir ? `cd "${relDir}" && ` : '';
    const pkg = await readNodeProject(pkgPath);
    if (pkg.scripts.typecheck) return `${prefix}npm run -s typecheck`;
    if (await exists(path.join(pkgDir, 'angular.json'))) {
      const appConfig = (await exists(path.join(pkgDir, 'tsconfig.app.json'))) ? 'tsconfig.app.json' : 'tsconfig.json';
      return `${prefix}npx tsc --noEmit -p ${appConfig}`;
    }
    if (await exists(path.join(pkgDir, 'tsconfig.json'))) return `${prefix}npx tsc --noEmit`;
    if (pkg.scripts.lint) return `${prefix}npm run -s lint`;
    return undefined;
  }
  if (await findUp(focusDir, root, (n) => n === 'go.mod')) return 'go build ./...';
  if (await findUp(focusDir, root, (n) => n === 'Cargo.toml')) return 'cargo check';
  if (await findUp(focusDir, root, (n) => n === 'Package.swift')) return 'swift build';
  if (await findUp(focusDir, root, (n) => n === 'pyproject.toml' || n === 'requirements.txt')) return 'python -m compileall -q .';
  return undefined;
}

function buildTree(files: string[], maxEntries: number): string[] {
  const dirs = new Set<string>();
  for (const f of files) {
    const parts = f.split('/');
    for (let i = 1; i < parts.length && i <= 4; i++) dirs.add(parts.slice(0, i).join('/') + '/');
  }
  const entries = [...dirs, ...files.filter((f) => f.split('/').length <= 4)].sort();
  return entries.length > maxEntries ? [...entries.slice(0, maxEntries), `… (${entries.length - maxEntries} more)`] : entries;
}

export interface InspectOptions {
  focusDir?: string;
  keywords?: string[];
  maxTree?: number;
}

export async function inspectProject(rootInput: string, options: InspectOptions = {}): Promise<ProjectProfile> {
  const root = path.resolve(rootInput);
  const focusDir = path.resolve(root, options.focusDir ?? '.');
  const files = await walkFiles(root, { maxDepth: 8, maxFiles: 6000 });
  const notes: string[] = [];

  const manifests = files.filter((f) => isManifest(path.basename(f)) && f.split('/').length <= 4);
  const languages: Record<string, number> = {};
  for (const f of files) {
    const lang = EXT_LANG[path.extname(f)];
    if (lang) languages[lang] = (languages[lang] ?? 0) + 1;
  }

  const stacks = new Set<StackKind>();
  let dotnet: DotnetProject | undefined;
  let node: NodeProject | undefined;

  const csproj =
    (await findUp(focusDir, root, (n) => n.endsWith('.csproj'))) ??
    (files.find((f) => f.endsWith('.csproj')) ? path.join(root, files.find((f) => f.endsWith('.csproj'))!) : undefined);
  if (csproj) {
    stacks.add('dotnet');
    dotnet = await readDotnetProject(csproj);
  }
  const pkg =
    (await findUp(focusDir, root, (n) => n === 'package.json')) ??
    (files.includes('package.json') ? path.join(root, 'package.json') : undefined);
  if (pkg) {
    stacks.add('node');
    node = await readNodeProject(pkg);
  }
  if (manifests.some((m) => /(pyproject\.toml|requirements\.txt)$/.test(m))) stacks.add('python');
  if (manifests.some((m) => m.endsWith('go.mod'))) stacks.add('go');
  if (manifests.some((m) => m.endsWith('Cargo.toml'))) stacks.add('rust');
  if (manifests.some((m) => m.endsWith('Package.swift')) || (languages.swift ?? 0) > 0) stacks.add('swift');

  // Style: prefer files near the focus dir, then the rest of the project.
  const relFocus = path.relative(root, focusDir).split(path.sep).join('/');
  const ordered = [
    ...files.filter((f) => relFocus && f.startsWith(relFocus + '/')),
    ...files.filter((f) => !(relFocus && f.startsWith(relFocus + '/'))),
  ].filter((f) => !/(\.d\.ts|\.spec\.ts|\.test\.ts|Designer\.cs|\.g\.cs|Migrations\/)/.test(f));
  const samples = await sampleFiles(root, ordered, ['.cs', '.ts', '.tsx', '.js', '.mjs', '.py', '.go'], 40);
  const style = detectStyle(samples, { dotnet, node });
  const primaryExt = dotnet ? '.cs' : '.ts';
  const ecIndent = await editorconfigIndent(root, primaryExt);
  if (ecIndent) style.indent = ecIndent;

  const keywordTokens = new Set(expandQuery((options.keywords ?? []).flatMap((k) => tokenize(k))).keys());
  const similarFiles: ProjectProfile['similarFiles'] = [];
  if (keywordTokens.size > 0) {
    const scored = [];
    for (const rel of ordered.filter((f) => EXT_LANG[path.extname(f)]).slice(0, 2000)) {
      const nameTokens = tokenize(rel);
      let score = nameTokens.filter((t) => keywordTokens.has(t)).length * 3;
      if (score === 0 && scored.length < 400) {
        const text = (await readTextIfExists(path.join(root, rel)))?.slice(0, 8000) ?? '';
        score = tokenize(text).filter((t) => keywordTokens.has(t)).length >= 2 ? 1 : 0;
      }
      if (score > 0) scored.push({ path: rel, score });
    }
    scored.sort((a, b) => b.score - a.score);
    for (const hit of scored.slice(0, 5)) {
      const text = (await readTextIfExists(path.join(root, hit.path))) ?? '';
      similarFiles.push({ ...hit, preview: text.split('\n').slice(0, 25).join('\n') });
    }
  }

  const suggestedNamespace = dotnet ? namespaceFor(dotnet, focusDir) : undefined;
  if (dotnet && style.identifierLanguage === 'tr') {
    notes.push('Codebase uses Turkish identifiers/comments: name new types and messages in Turkish to match.');
  }
  if (node?.frameworks.includes('angular')) notes.push('Angular project: prefer standalone APIs and functional interceptors/guards.');

  return {
    root,
    focusDir: path.relative(root, focusDir).split(path.sep).join('/') || '.',
    stacks: [...stacks],
    manifests,
    dotnet: dotnet ? { ...dotnet, csproj: path.relative(root, dotnet.csproj) } : undefined,
    node: node ? { ...node, packageJson: path.relative(root, node.packageJson) } : undefined,
    languages,
    tree: buildTree(files, options.maxTree ?? 150),
    style,
    suggestedNamespace,
    similarFiles,
    verifyCommand: await detectVerifyCommand(root, focusDir),
    notes,
  };
}

/** Values for AUTO_PLACEHOLDERS derived from the profile. */
export function autoVars(profile: ProjectProfile): Record<string, string> {
  return {
    NAMESPACE: profile.suggestedNamespace ?? '',
    ROOT_NAMESPACE: profile.dotnet?.rootNamespace ?? '',
    PROJECT_NAME: profile.dotnet?.rootNamespace ?? profile.node?.name ?? path.basename(profile.root),
  };
}

/** Dependencies declared by a pattern that the target project does not seem to have. */
export function missingDependencies(profile: ProjectProfile, dependencies: string[]): string[] {
  const missing: string[] = [];
  for (const raw of dependencies) {
    const dep = raw.replace(/^(nuget|npm|pip):/, '');
    if (raw.startsWith('nuget:') || (!raw.includes(':') && profile.dotnet && /^[A-Z]/.test(dep))) {
      const d = profile.dotnet;
      if (!d) {
        missing.push(raw);
        continue;
      }
      const sharedFramework =
        d.sdk.includes('Web') && (dep.startsWith('Microsoft.AspNetCore.') || dep.startsWith('Microsoft.Extensions.'));
      if (!sharedFramework && !d.packages.some((p) => p.toLowerCase() === dep.toLowerCase())) missing.push(raw);
      continue;
    }
    if (raw.startsWith('npm:') || profile.node) {
      const n = profile.node;
      if (!n || ![...n.dependencies, ...n.devDependencies].includes(dep)) missing.push(raw);
      continue;
    }
    missing.push(raw);
  }
  return missing;
}
