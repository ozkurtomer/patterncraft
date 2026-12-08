import { promises as fs } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ChangeSet, listBackups, rollback } from '../src/safety/changeset.js';
import { PathGuard } from '../src/safety/paths.js';
import { tempDir, writeFiles } from './helpers.js';

describe('ChangeSet', () => {
  it('stages in memory, shows a diff, commits with backups and rolls back', async () => {
    const root = await tempDir();
    await writeFiles(root, { 'src/a.ts': 'export const a = 1;\n' });
    const cs = new ChangeSet(new PathGuard(root));

    const { diff } = await cs.stage('src/a.ts', 'export const a = 2;\n');
    await cs.stage('src/b.ts', 'export const b = 1;\n');
    expect(diff).toContain('-export const a = 1;');
    expect(diff).toContain('+export const a = 2;');
    expect(await fs.readFile(path.join(root, 'src/a.ts'), 'utf8')).toBe('export const a = 1;\n');
    expect(await cs.read('src/a.ts')).toBe('export const a = 2;\n');

    const manifest = await cs.commit('test');
    expect(manifest!.overwritten).toEqual(['src/a.ts']);
    expect(manifest!.created).toEqual(['src/b.ts']);
    expect(await fs.readFile(path.join(root, 'src/a.ts'), 'utf8')).toBe('export const a = 2;\n');
    expect(cs.allChanges().map((c) => c.path).sort()).toEqual(['src/a.ts', 'src/b.ts']);

    await rollback(root);
    expect(await fs.readFile(path.join(root, 'src/a.ts'), 'utf8')).toBe('export const a = 1;\n');
    await expect(fs.access(path.join(root, 'src/b.ts'))).rejects.toThrow();
    expect(await listBackups(root)).toEqual([]);
  });

  it('refuses to commit when the file changed on disk after staging', async () => {
    const root = await tempDir();
    await writeFiles(root, { 'a.txt': 'one\n' });
    const cs = new ChangeSet(new PathGuard(root));
    await cs.stage('a.txt', 'two\n');
    await fs.writeFile(path.join(root, 'a.txt'), 'edited by the user\n');
    await expect(cs.commit('x')).rejects.toThrow(/Conflict/);
    expect(await fs.readFile(path.join(root, 'a.txt'), 'utf8')).toBe('edited by the user\n');
  });

  it('saves a plan and refuses to apply it once stale', async () => {
    const root = await tempDir();
    await writeFiles(root, { 'a.txt': 'one\n' });
    const first = new ChangeSet(new PathGuard(root));
    await first.stage('a.txt', 'two\n');
    const plan = await first.savePlan('demo', 'summary');

    const second = new ChangeSet(new PathGuard(root));
    await second.loadPlan(plan.id);
    expect(second.pending()).toHaveLength(1);

    await fs.writeFile(path.join(root, 'a.txt'), 'changed\n');
    await expect(new ChangeSet(new PathGuard(root)).loadPlan(plan.id)).rejects.toThrow(/stale/);
    await expect(new ChangeSet(new PathGuard(root)).loadPlan('../../etc')).rejects.toThrow(/Invalid plan id/);
  });

  it('never stages outside the root', async () => {
    const cs = new ChangeSet(new PathGuard(await tempDir()));
    await expect(cs.stage('../x.txt', 'x')).rejects.toThrow(/outside the project root/);
    await expect(cs.stage('.git/hooks/pre-commit', 'x')).rejects.toThrow(/protected/);
  });
});
