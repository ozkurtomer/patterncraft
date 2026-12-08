import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createTwoFilesPatch } from 'diff';
import { PathGuard } from './paths.js';
import { readTextIfExists, writeTextEnsuringDir } from '../util/fs.js';

/**
 * A ChangeSet stages file writes in memory (an overlay on top of the disk).
 * Nothing touches the disk until commit(): then every existing file is backed
 * up under <root>/.patterncraft/backups/<id>/ with a manifest that `rollback`
 * can replay. Plans can be saved for a later, deterministic apply (dry-run →
 * review → apply without asking the LLM again).
 */

export interface StagedChange {
  /** POSIX path relative to the project root. */
  path: string;
  /** Content on disk when the change was staged, null if the file did not exist. */
  before: string | null;
  after: string;
}

export interface BackupManifest {
  id: string;
  createdAt: string;
  root: string;
  label: string;
  /** Files that existed and were overwritten (copies are stored next to the manifest). */
  overwritten: string[];
  /** Files that were created and must be deleted on rollback. */
  created: string[];
}

export interface SavedPlan {
  id: string;
  createdAt: string;
  patternId: string;
  root: string;
  changes: StagedChange[];
  summary: string;
}

export function unifiedDiff(relPath: string, before: string | null, after: string): string {
  return createTwoFilesPatch(
    before === null ? '/dev/null' : `a/${relPath}`,
    `b/${relPath}`,
    before ?? '',
    after,
    undefined,
    undefined,
    { context: 3 },
  );
}

export function diffStats(before: string | null, after: string): { added: number; removed: number } {
  const patch = unifiedDiff('x', before, after).split('\n');
  let added = 0;
  let removed = 0;
  for (const line of patch) {
    if (line.startsWith('+') && !line.startsWith('+++')) added++;
    if (line.startsWith('-') && !line.startsWith('---')) removed++;
  }
  return { added, removed };
}

export class ChangeSet {
  private readonly staged = new Map<string, StagedChange>();
  /** Paths written to disk by commit() in this session (for one rollback). */
  private readonly committed: BackupManifest[] = [];
  /** First `before` and latest `after` for every committed path. */
  private readonly history = new Map<string, StagedChange>();

  constructor(readonly guard: PathGuard) {}

  get root(): string {
    return this.guard.root;
  }

  /** Read through the overlay: staged content first, then disk. */
  async read(relOrAbs: string): Promise<string | null> {
    const abs = await this.guard.resolve(relOrAbs);
    const rel = this.guard.relative(abs);
    const staged = this.staged.get(rel);
    if (staged) return staged.after;
    return readTextIfExists(abs);
  }

  async stage(relOrAbs: string, content: string): Promise<{ change: StagedChange; diff: string }> {
    const abs = await this.guard.resolveForWrite(relOrAbs);
    const rel = this.guard.relative(abs);
    const existing = this.staged.get(rel);
    const before = existing ? existing.before : await readTextIfExists(abs);
    const change: StagedChange = { path: rel, before, after: content };
    this.staged.set(rel, change);
    return { change, diff: unifiedDiff(rel, before, content) };
  }

  pending(): StagedChange[] {
    return [...this.staged.values()].filter((c) => c.before !== c.after);
  }

  hasPending(): boolean {
    return this.pending().length > 0;
  }

  diff(): string {
    return this.pending()
      .map((c) => unifiedDiff(c.path, c.before, c.after))
      .join('\n');
  }

  /**
   * Write staged changes to disk with backups. Detects conflicts: if a file
   * changed on disk after it was staged, nothing is written.
   */
  async commit(label: string): Promise<BackupManifest | null> {
    const changes = this.pending();
    if (changes.length === 0) return null;

    for (const change of changes) {
      const abs = await this.guard.resolveForWrite(change.path);
      const current = await readTextIfExists(abs);
      if (current !== change.before) {
        throw new Error(`Conflict: ${change.path} changed on disk since it was staged. Re-run the command.`);
      }
    }

    const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
    const backupDir = path.join(this.root, '.patterncraft', 'backups', id);
    const manifest: BackupManifest = { id, createdAt: new Date().toISOString(), root: this.root, label, overwritten: [], created: [] };

    for (const change of changes) {
      if (change.before !== null) {
        await writeTextEnsuringDir(path.join(backupDir, 'files', change.path), change.before);
        manifest.overwritten.push(change.path);
      } else {
        manifest.created.push(change.path);
      }
    }
    await writeTextEnsuringDir(path.join(backupDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

    for (const change of changes) {
      const abs = await this.guard.resolveForWrite(change.path);
      await writeTextEnsuringDir(abs, change.after);
    }

    for (const change of changes) {
      const previous = this.history.get(change.path);
      this.history.set(change.path, { path: change.path, before: previous ? previous.before : change.before, after: change.after });
    }
    // The overlay now equals the disk; future stages diff against the new baseline.
    this.staged.clear();
    this.committed.push(manifest);
    return manifest;
  }

  /** Net effect of this session: committed history overlaid with still-pending changes. */
  allChanges(): StagedChange[] {
    const merged = new Map<string, StagedChange>(this.history);
    for (const change of this.pending()) {
      const previous = merged.get(change.path);
      merged.set(change.path, { path: change.path, before: previous ? previous.before : change.before, after: change.after });
    }
    return [...merged.values()].filter((c) => c.before !== c.after);
  }

  /** Unified diff of the net effect of this session. */
  fullDiff(): string {
    return this.allChanges()
      .map((c) => unifiedDiff(c.path, c.before, c.after))
      .join('\n');
  }

  committedBackups(): BackupManifest[] {
    return [...this.committed];
  }

  async savePlan(patternId: string, summary: string): Promise<SavedPlan> {
    const plan: SavedPlan = {
      id: randomUUID().slice(0, 12),
      createdAt: new Date().toISOString(),
      patternId,
      root: this.root,
      changes: this.pending(),
      summary,
    };
    await writeTextEnsuringDir(path.join(this.root, '.patterncraft', 'plans', `${plan.id}.json`), JSON.stringify(plan, null, 2) + '\n');
    return plan;
  }

  async loadPlan(planId: string): Promise<SavedPlan> {
    if (!/^[a-zA-Z0-9-]+$/.test(planId)) throw new Error(`Invalid plan id: ${planId}`);
    const raw = await readTextIfExists(path.join(this.root, '.patterncraft', 'plans', `${planId}.json`));
    if (raw === null) throw new Error(`Plan ${planId} not found under ${this.root}/.patterncraft/plans`);
    const plan = JSON.parse(raw) as SavedPlan;
    for (const change of plan.changes) {
      const abs = await this.guard.resolveForWrite(change.path);
      const current = await readTextIfExists(abs);
      if (current !== change.before) {
        throw new Error(`Plan ${planId} is stale: ${change.path} changed since the dry run. Run the dry run again.`);
      }
      this.staged.set(change.path, { ...change });
    }
    return plan;
  }
}

export async function listBackups(root: string): Promise<BackupManifest[]> {
  const dir = path.join(path.resolve(root), '.patterncraft', 'backups');
  let names: string[] = [];
  try {
    names = await fs.readdir(dir);
  } catch {
    return [];
  }
  const manifests: BackupManifest[] = [];
  for (const name of names.filter((n) => !n.endsWith('.rolled-back')).sort()) {
    const raw = await readTextIfExists(path.join(dir, name, 'manifest.json'));
    if (raw) manifests.push(JSON.parse(raw) as BackupManifest);
  }
  return manifests;
}

/** Undo a commit: restore overwritten files, delete created ones. Defaults to the latest backup. */
export async function rollback(root: string, backupId?: string): Promise<BackupManifest> {
  const guard = new PathGuard(root);
  const backups = await listBackups(guard.root);
  const manifest = backupId ? backups.find((b) => b.id === backupId) : backups[backups.length - 1];
  if (!manifest) throw new Error(backupId ? `Backup ${backupId} not found` : 'No backups found');
  const backupDir = path.join(guard.root, '.patterncraft', 'backups', manifest.id);
  for (const rel of manifest.overwritten) {
    const content = await readTextIfExists(path.join(backupDir, 'files', rel));
    if (content === null) throw new Error(`Backup copy missing for ${rel}`);
    await writeTextEnsuringDir(await guard.resolveForWrite(rel), content);
  }
  for (const rel of manifest.created) {
    const abs = await guard.resolveForWrite(rel);
    await fs.rm(abs, { force: true });
  }
  await fs.rename(backupDir, `${backupDir}.rolled-back`);
  return manifest;
}
