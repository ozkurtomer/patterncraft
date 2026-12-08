import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildIndex, loadOrBuildIndex, loadPatternById } from '../src/library/indexer.js';
import { scanLibraries } from '../src/library/scanner.js';
import { searchIndex, tokenize } from '../src/library/search.js';
import { findPlaceholders, parseVarAssignments, renderTemplate, resolveVars } from '../src/library/template.js';
import { EXAMPLES, tempDir, writeFiles } from './helpers.js';

describe('library scanner + index', () => {
  it('loads every bundled example without issues', async () => {
    const { patterns, issues } = await scanLibraries([EXAMPLES]);
    expect(issues).toEqual([]);
    expect(patterns.map((p) => p.meta.id).sort()).toEqual([
      'angular-api-interceptor',
      'dotnet-correlation-logging',
      'dotnet-http-retry-handler',
      'dotnet-result-problemdetails',
    ]);
  });

  it('declares every placeholder used by the templates', async () => {
    const { patterns } = await scanLibraries([EXAMPLES]);
    for (const p of patterns) {
      const declared = new Set([...p.meta.placeholders.map((x) => x.name), 'NAMESPACE', 'ROOT_NAMESPACE', 'PROJECT_NAME']);
      for (const f of p.files) {
        for (const used of findPlaceholders(f.content + f.target)) expect(declared, `${p.meta.id}:${used}`).toContain(used);
      }
    }
  });

  it('reports invalid patterns and duplicate ids instead of crashing', async () => {
    const lib = await tempDir();
    await writeFiles(lib, {
      'bad/meta.yaml': 'id: Not Kebab\ntitle: x\nlanguage: ts\nfiles: []\n',
      'missing/meta.yaml': 'id: missing-file\ntitle: x\nlanguage: ts\nfiles:\n  - source: files/nope.ts\n    target: nope.ts\n',
      'escape/meta.yaml': 'id: escape\ntitle: x\nlanguage: ts\nfiles:\n  - source: ../../etc/passwd\n    target: x\n',
    });
    const { patterns, issues } = await scanLibraries([lib, EXAMPLES, EXAMPLES]);
    expect(patterns).toHaveLength(4);
    expect(issues.map((i) => i.message).join('\n')).toMatch(/kebab-case/);
    expect(issues.map((i) => i.message).join('\n')).toMatch(/template file not found/);
    expect(issues.map((i) => i.message).join('\n')).toMatch(/escapes pattern folder/);
    expect(issues.filter((i) => i.message.includes('duplicate'))).toHaveLength(4);
  });

  it('writes index.json and reuses it', async () => {
    const home = await tempDir();
    const indexPath = path.join(home, 'index.json');
    const built = await buildIndex([EXAMPLES], indexPath);
    const loaded = await loadOrBuildIndex([EXAMPLES], indexPath);
    expect(loaded.builtAt).toBe(built.builtAt);
    const pattern = await loadPatternById(loaded, 'dotnet-http-retry-handler');
    expect(pattern.files[0]!.content).toContain('class RetryHandler');
  });
});

describe('search', () => {
  it('ranks the obvious pattern first', async () => {
    const index = await buildIndex([EXAMPLES], path.join(await tempDir(), 'index.json'));
    expect(searchIndex(index, 'retry client')[0]!.entry.id).toBe('dotnet-http-retry-handler');
    expect(searchIndex(index, 'correlation id logging')[0]!.entry.id).toBe('dotnet-correlation-logging');
    expect(searchIndex(index, 'hata yönetimi problem details')[0]!.entry.id).toBe('dotnet-result-problemdetails');
    expect(searchIndex(index, 'angular interceptor')[0]!.entry.id).toBe('angular-api-interceptor');
    expect(searchIndex(index, 'dotnet-result-problemdetails')[0]!.score).toBeGreaterThan(100);
  });

  it('applies filters', async () => {
    const index = await buildIndex([EXAMPLES], path.join(await tempDir(), 'index.json'));
    const ts = searchIndex(index, 'retry', { language: 'typescript' });
    expect(ts.map((h) => h.entry.id)).toEqual(['angular-api-interceptor']);
    expect(searchIndex(index, 'retry', { tags: ['delegatinghandler'] }).map((h) => h.entry.id)).toEqual(['dotnet-http-retry-handler']);
    expect(searchIndex(index, 'kubernetes helm chart')).toEqual([]);
  });

  it('tokenizes camelCase and folds Turkish characters', () => {
    expect(tokenize('HataYönetimi retryHandler')).toEqual(['hata', 'yonetimi', 'retry', 'handler']);
  });
});

describe('templates', () => {
  it('renders placeholders and reports missing ones', () => {
    const out = renderTemplate('namespace {{NAMESPACE}};\nconst x = {{ MAX }};\n{{OTHER}}', { NAMESPACE: 'A.B', MAX: '3' });
    expect(out.output).toBe('namespace A.B;\nconst x = 3;\n{{OTHER}}');
    expect(out.missing).toEqual(['OTHER']);
  });

  it('merges defaults < auto < user values', async () => {
    const { patterns } = await scanLibraries([EXAMPLES]);
    const retry = patterns.find((p) => p.meta.id === 'dotnet-http-retry-handler')!;
    const vars = resolveVars(retry, { NAMESPACE: 'Auto.Ns', ROOT_NAMESPACE: '' }, parseVarAssignments(['MAX_RETRIES=5']));
    expect(vars).toMatchObject({ NAMESPACE: 'Auto.Ns', MAX_RETRIES: '5', BASE_DELAY_MS: '200' });
    expect(vars.ROOT_NAMESPACE).toBeUndefined();
    expect(() => parseVarAssignments(['nope'])).toThrow(/NAME=value/);
  });
});
