import { promises as fs } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PathGuard, PathGuardError } from '../src/safety/paths.js';
import { tempDir, writeFiles } from './helpers.js';

describe('PathGuard', () => {
  it('resolves paths inside the root', async () => {
    const root = await tempDir();
    const guard = new PathGuard(root);
    expect(await guard.resolve('src/a.ts')).toBe(path.join(root, 'src/a.ts'));
    expect(await guard.resolve(path.join(root, 'b.cs'))).toBe(path.join(root, 'b.cs'));
  });

  it('blocks ../ traversal and absolute paths outside the root', async () => {
    const guard = new PathGuard(await tempDir());
    await expect(guard.resolve('../escape.txt')).rejects.toBeInstanceOf(PathGuardError);
    await expect(guard.resolve('src/../../escape.txt')).rejects.toBeInstanceOf(PathGuardError);
    await expect(guard.resolve('/etc/passwd')).rejects.toBeInstanceOf(PathGuardError);
    await expect(guard.resolve('a\0b')).rejects.toBeInstanceOf(PathGuardError);
  });

  it('blocks symlinks that point outside the root', async () => {
    const root = await tempDir();
    const outside = await tempDir();
    await fs.symlink(outside, path.join(root, 'link'));
    const guard = new PathGuard(root);
    await expect(guard.resolve('link/file.txt')).rejects.toThrow(/symlink/);
  });

  it('denies writes to protected locations and env files', async () => {
    const root = await tempDir();
    await writeFiles(root, { 'README.md': 'x' });
    const guard = new PathGuard(root);
    for (const bad of ['.git/config', 'node_modules/x/index.js', 'src/Api/bin/Debug/a.dll', 'src/Api/obj/x.cs', '.env', 'config/.env.local', '.patterncraft/x']) {
      await expect(guard.resolveForWrite(bad)).rejects.toBeInstanceOf(PathGuardError);
    }
    await expect(guard.resolveForWrite('src/environment.ts')).resolves.toBe(path.join(root, 'src/environment.ts'));
  });
});
