import path from 'node:path';
import type { PatterncraftConfig } from '../config.js';
import { loadOrBuildIndex, loadPatternById, type PatternIndex } from '../library/indexer.js';
import { searchIndex, type SearchHit } from '../library/search.js';
import type { LoadedPattern } from '../library/schema.js';
import { renderTemplate, resolveVars } from '../library/template.js';
import type { LLMProvider } from '../llm/types.js';
import { Logger } from '../logger.js';
import { autoVars, findProjectRoot, inspectProject, missingDependencies } from '../project/inspect.js';
import { runVerification, type VerifyResult } from '../project/verify.js';
import { ChangeSet, diffStats } from '../safety/changeset.js';
import { PathGuard } from '../safety/paths.js';
import { IntegrationSession, type Approver, type SessionStatus } from './session.js';

/**
 * High-level "apply a pattern" use case shared by the CLI and the MCP server.
 *
 * Modes:
 *   • agent (LLM available): full adaptive integration loop with self-healing
 *   • deterministic (no LLM): placeholder rendering + auto namespace, verify once
 *   • plan: apply a previously saved dry-run plan (no LLM call needed), then verify
 */

export interface ApplyRequest {
  /** Pattern id or free-text query. */
  pattern: string;
  /** Destination folder. */
  into: string;
  /** Project root; detected from `into` when omitted. */
  root?: string;
  dryRun: boolean;
  vars?: Record<string, string>;
  /** undefined = auto-detect; null = skip. */
  verifyCommand?: string | null;
  /** Extra instructions from the user ("use Serilog", "name it HttpTekrarDeneme"). */
  instructions?: string;
  /** Apply a saved dry-run plan instead of generating again. */
  planId?: string;
  approve: Approver;
}

export interface ApplyResult {
  status: SessionStatus | 'not_found';
  mode: 'agent' | 'deterministic' | 'plan';
  root: string;
  patternId?: string;
  candidates: Array<{ id: string; title: string; score: number }>;
  files: Array<{ path: string; created: boolean; added: number; removed: number }>;
  diff: string;
  planId?: string;
  backups: string[];
  verification?: Pick<VerifyResult, 'command' | 'ok' | 'exitCode' | 'output'>;
  missingDependencies: string[];
  summary: string;
  followUps: string[];
  iterations: number;
  fixAttempts: number;
}

function pickCandidates(index: PatternIndex, query: string): SearchHit[] {
  return searchIndex(index, query, {}, 3);
}

function fileSummaries(changes: ChangeSet): ApplyResult['files'] {
  return changes.allChanges().map((c) => ({ path: c.path, created: c.before === null, ...diffStats(c.before, c.after) }));
}

function verificationSummary(v?: VerifyResult): ApplyResult['verification'] {
  return v ? { command: v.command, ok: v.ok, exitCode: v.exitCode, output: v.output } : undefined;
}

export async function applyPattern(
  config: PatterncraftConfig,
  provider: LLMProvider | undefined,
  request: ApplyRequest,
  logger = new Logger(),
): Promise<ApplyResult> {
  const into = path.resolve(request.into);
  const root = path.resolve(request.root ?? (await findProjectRoot(into)));
  const guard = new PathGuard(root);
  await guard.resolve(path.relative(root, into) || '.');
  const changes = new ChangeSet(guard);
  const index = await loadOrBuildIndex(config.library, config.indexPath);

  logger.info(`project root: ${root}`);

  // ── Plan mode ────────────────────────────────────────────────────────────
  if (request.planId) {
    const plan = await changes.loadPlan(request.planId);
    const diff = changes.diff();
    const approved = await request.approve(changes.pending(), diff);
    const base: ApplyResult = {
      status: 'rejected',
      mode: 'plan',
      root,
      patternId: plan.patternId,
      candidates: [],
      files: fileSummaries(changes),
      diff,
      backups: [],
      missingDependencies: [],
      summary: plan.summary,
      followUps: [],
      iterations: 0,
      fixAttempts: 0,
    };
    if (!approved) return base;
    const manifest = await changes.commit(`plan ${plan.id}`);
    const command = request.verifyCommand === null ? undefined : request.verifyCommand ?? (await inspectProject(root, { focusDir: into })).verifyCommand;
    let verification: VerifyResult | undefined;
    if (command) {
      logger.info(`  $ ${command}`);
      verification = await runVerification(command, root, config.agent.verifyTimeoutSec);
    }
    if (verification && !verification.ok && provider) {
      logger.warn('verification failed after applying the plan → starting self-healing loop');
      const session = new IntegrationSession({
        provider,
        index,
        changes,
        into,
        agent: { ...config.agent, maxIterations: config.agent.maxFixAttempts * 2 + 2 },
        dryRun: false,
        verifyCommand: command,
        approve: request.approve,
        logger,
      });
      const written = plan.changes.map((c) => c.path).join(', ');
      const result = await session.run(
        `Files ${written} were just written from pattern "${plan.patternId}" but verification failed.\n` +
          `Read them with read_target_file, fix the errors, then call run_verification.\n\n${verification.output}`,
      );
      return {
        ...base,
        status: result.status,
        files: fileSummaries(changes),
        diff: changes.fullDiff(),
        backups: [manifest!, ...result.backups].filter(Boolean).map((b) => b.id),
        verification: verificationSummary(result.verification ?? verification),
        followUps: result.followUps,
        iterations: result.iterations,
        fixAttempts: result.fixAttempts,
      };
    }
    return {
      ...base,
      status: verification && !verification.ok ? 'verification_failed' : 'applied',
      backups: manifest ? [manifest.id] : [],
      verification: verificationSummary(verification),
    };
  }

  // ── Resolve pattern ──────────────────────────────────────────────────────
  const exact = index.entries.find((e) => e.id === request.pattern);
  const hits = exact ? [{ entry: exact, score: 100, matched: [] }] : pickCandidates(index, request.pattern);
  const candidates = hits.map((h) => ({ id: h.entry.id, title: h.entry.title, score: h.score }));
  if (hits.length === 0) {
    return {
      status: 'not_found',
      mode: provider ? 'agent' : 'deterministic',
      root,
      candidates,
      files: [],
      diff: '',
      backups: [],
      missingDependencies: [],
      summary: `No pattern matches "${request.pattern}". Try \`patterncraft search\`.`,
      followUps: [],
      iterations: 0,
      fixAttempts: 0,
    };
  }
  const best = await loadPatternById(index, hits[0]!.entry.id);
  const profile = await inspectProject(root, { focusDir: into, keywords: best.meta.tags });
  const missing = missingDependencies(profile, best.meta.dependencies);

  // ── Deterministic mode ───────────────────────────────────────────────────
  if (!provider) {
    return applyDeterministic(config, best, { root, into, changes, request, profile, missing, candidates, logger });
  }

  // ── Agent mode ───────────────────────────────────────────────────────────
  const session = new IntegrationSession({
    provider,
    index,
    changes,
    into,
    agent: config.agent,
    dryRun: request.dryRun,
    verifyCommand: request.verifyCommand,
    approve: request.approve,
    logger,
  });
  const relInto = path.relative(root, into) || '.';
  const task = [
    `Integrate a pattern into the project at root "${root}".`,
    `Destination folder (relative to root): ${relInto}`,
    `User request: ${request.pattern}`,
    request.instructions ? `Extra instructions: ${request.instructions}` : '',
    `Best candidates from the library:\n${candidates.map((c) => `- ${c.id} (score ${c.score}): ${c.title}`).join('\n')}`,
    Object.keys(request.vars ?? {}).length ? `Placeholder values chosen by the user: ${JSON.stringify(request.vars)}` : '',
    missing.length ? `Dependencies the project seems to lack: ${missing.join(', ')} (mention them in follow_ups; do not edit manifests).` : '',
    request.dryRun ? 'This is a DRY RUN: stage files with write_adapted_file, then call finish.' : '',
    'Start with inspect_target.',
  ]
    .filter(Boolean)
    .join('\n');

  const result = await session.run(task);
  let planId: string | undefined;
  const diff = changes.fullDiff();
  if (request.dryRun && changes.hasPending()) {
    planId = (await changes.savePlan(result.patternIds[0] ?? best.meta.id, result.summary)).id;
  }
  return {
    status: result.status,
    mode: 'agent',
    root,
    patternId: result.patternIds[0] ?? best.meta.id,
    candidates,
    files: fileSummaries(changes),
    diff,
    planId,
    backups: result.backups.map((b) => b.id),
    verification: verificationSummary(result.verification),
    missingDependencies: missing,
    summary: result.summary,
    followUps: [...result.followUps, ...missing.map((d) => `install dependency: ${d}`)],
    iterations: result.iterations,
    fixAttempts: result.fixAttempts,
  };
}

interface DeterministicContext {
  root: string;
  into: string;
  changes: ChangeSet;
  request: ApplyRequest;
  profile: Awaited<ReturnType<typeof inspectProject>>;
  missing: string[];
  candidates: ApplyResult['candidates'];
  logger: Logger;
}

async function applyDeterministic(config: PatterncraftConfig, pattern: LoadedPattern, ctx: DeterministicContext): Promise<ApplyResult> {
  const { root, into, changes, request, profile, missing, candidates, logger } = ctx;
  const vars = resolveVars(pattern, autoVars(profile), request.vars ?? {});
  const unresolved = new Set<string>();
  logger.step(1, 3, 'render templates', pattern.meta.id);
  for (const file of pattern.files) {
    const target = renderTemplate(file.target, vars);
    const content = renderTemplate(file.content, vars);
    [...target.missing, ...content.missing].forEach((m) => unresolved.add(m));
    const rel = path.relative(root, path.resolve(into, target.output));
    const existing = await changes.read(rel);
    if (existing !== null && existing !== content.output) {
      logger.warn(`${rel} exists; it will be overwritten (a backup is kept)`);
    }
    await changes.stage(rel, content.output);
  }

  const base: ApplyResult = {
    status: 'dry-run',
    mode: 'deterministic',
    root,
    patternId: pattern.meta.id,
    candidates,
    files: fileSummaries(changes),
    diff: changes.diff(),
    backups: [],
    missingDependencies: missing,
    summary: `Rendered ${pattern.files.length} file(s) from ${pattern.meta.id} without an LLM (placeholders + namespace only).`,
    followUps: [
      ...missing.map((d) => `install dependency: ${d}`),
      ...pattern.meta.adaptation_notes,
    ],
    iterations: 0,
    fixAttempts: 0,
  };

  if (unresolved.size > 0) {
    return {
      ...base,
      status: 'no_changes',
      summary: `Missing values for placeholders: ${[...unresolved].join(', ')}. Pass them with --set NAME=value.`,
    };
  }
  if (request.dryRun) {
    const plan = await changes.savePlan(pattern.meta.id, base.summary);
    return { ...base, planId: plan.id };
  }

  logger.step(2, 3, 'write files');
  const approved = await request.approve(changes.pending(), base.diff);
  if (!approved) return { ...base, status: 'rejected' };
  const manifest = await changes.commit(`deterministic ${pattern.meta.id}`);
  const command = request.verifyCommand === null ? undefined : request.verifyCommand ?? profile.verifyCommand;
  let verification: VerifyResult | undefined;
  if (command) {
    logger.step(3, 3, 'run verification', command);
    verification = await runVerification(command, root, config.agent.verifyTimeoutSec);
    if (verification.ok) logger.success('verification passed');
    else logger.warn('verification failed (no LLM configured for self-healing; see output)');
  }
  return {
    ...base,
    status: verification && !verification.ok ? 'verification_failed' : 'applied',
    files: fileSummaries(changes),
    backups: manifest ? [manifest.id] : [],
    verification: verificationSummary(verification),
  };
}
