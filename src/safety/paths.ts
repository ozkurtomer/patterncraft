import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * Path-traversal guard. Every path the agent (or an MCP client) hands us is
 * resolved against the project root and must stay inside it, including after
 * following symlinks. Some locations are always off limits for writes.
 */

export class PathGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PathGuardError';
  }
}

const WRITE_DENYLIST = ['.git', 'node_modules', '.patterncraft', 'bin', 'obj', '.env'];

function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Resolve symlinks of the deepest existing ancestor (the file may not exist yet). */
async function realpathOfExistingAncestor(p: string): Promise<string> {
  let current = p;
  const rest: string[] = [];
  for (;;) {
    try {
      const real = await fs.realpath(current);
      return path.join(real, ...rest.reverse());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = path.dirname(current);
      if (parent === current) return p;
      rest.push(path.basename(current));
      current = parent;
    }
  }
}

export class PathGuard {
  readonly root: string;
  private realRoot: string | null = null;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  private async getRealRoot(): Promise<string> {
    if (!this.realRoot) this.realRoot = await fs.realpath(this.root);
    return this.realRoot;
  }

  /** Returns the absolute path if `input` stays inside the root, throws otherwise. */
  async resolve(input: string): Promise<string> {
    if (typeof input !== 'string' || input.trim() === '') throw new PathGuardError('Empty path');
    if (input.includes('\0')) throw new PathGuardError('Path contains a NUL byte');
    const abs = path.resolve(this.root, input);
    if (!isInside(this.root, abs)) {
      throw new PathGuardError(`Refusing path outside the project root: ${input}`);
    }
    const realRoot = await this.getRealRoot();
    const real = await realpathOfExistingAncestor(abs);
    if (!isInside(realRoot, real)) {
      throw new PathGuardError(`Refusing path that escapes the project root through a symlink: ${input}`);
    }
    return abs;
  }

  /** Like resolve(), plus a denylist of folders/files the agent must never write. */
  async resolveForWrite(input: string): Promise<string> {
    const abs = await this.resolve(input);
    const rel = this.relative(abs);
    if (rel === '') throw new PathGuardError('Refusing to write the project root itself');
    const segments = rel.split('/');
    for (const segment of segments) {
      if (WRITE_DENYLIST.includes(segment)) {
        throw new PathGuardError(`Refusing to write inside protected location "${segment}": ${rel}`);
      }
    }
    if (/^\.env(\..*)?$/.test(segments[segments.length - 1]!)) {
      throw new PathGuardError(`Refusing to write environment/secret file: ${rel}`);
    }
    return abs;
  }

  relative(abs: string): string {
    return path.relative(this.root, abs).split(path.sep).join('/');
  }
}
