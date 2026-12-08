import path from 'node:path';
import type { AgentConfig } from '../config.js';
import type { PatternIndex } from '../library/indexer.js';
import { loadPatternById } from '../library/indexer.js';
import { searchIndex } from '../library/search.js';
import type { LoadedPattern } from '../library/schema.js';
import { findPlaceholders } from '../library/template.js';
import type { ChatMessage, LLMProvider, ToolCall } from '../llm/types.js';
import { parseTextToolCall } from '../llm/types.js';
import { Logger } from '../logger.js';
import { inspectProject, type ProjectProfile } from '../project/inspect.js';
import { runVerification, type VerifyResult } from '../project/verify.js';
import { ChangeSet, diffStats, type BackupManifest, type StagedChange } from '../safety/changeset.js';
import { PathGuardError } from '../safety/paths.js';
import { walkFiles } from '../util/fs.js';
import { truncateMiddle } from '../util/text.js';
import { APPLY_SYSTEM_PROMPT } from './prompts.js';
import { AGENT_TOOLS, AGENT_TOOL_NAMES } from './tools.js';

/**
 * The Adaptive Integration Loop (ReAct / tool-use):
 *   discover → match → adapt & write (staged) → verify → self-heal (≤ maxFixAttempts) → finish
 *
 * Guardrails enforced here, not left to the model:
 *   • max_iterations: hard cap on LLM turns
 *   • max fix attempts after a failed verification
 *   • writes are staged in a ChangeSet (path guard, backups, diff, approval)
 *   • existing files must be read before they are overwritten
 *   • the verification command is fixed by detection/config; the model cannot choose a command
 *   • unresolved {{PLACEHOLDERS}} are rejected
 */

export type Approver = (changes: StagedChange[], diff: string) => Promise<boolean>;

export type SessionStatus = 'applied' | 'dry-run' | 'rejected' | 'verification_failed' | 'max_iterations' | 'no_changes';

export interface SessionOptions {
  provider: LLMProvider;
  index: PatternIndex;
  changes: ChangeSet;
  /** Destination folder (absolute). */
  into: string;
  agent: AgentConfig;
  dryRun: boolean;
  /** undefined = auto-detect; null = skip verification. */
  verifyCommand?: string | null;
  approve: Approver;
  logger?: Logger;
  maxFilesPerRun?: number;
}

export interface SessionResult {
  status: SessionStatus;
  summary: string;
  followUps: string[];
  iterations: number;
  fixAttempts: number;
  verification?: VerifyResult;
  backups: BackupManifest[];
  patternIds: string[];
  transcript: ChatMessage[];
}

interface ToolOutcome {
  content: string;
  finished?: { summary: string; followUps: string[] };
}

export class IntegrationSession {
  private readonly log: Logger;
  private profile: ProjectProfile | undefined;
  private readonly readPaths = new Set<string>();
  private readonly patternsRead = new Map<string, LoadedPattern>();
  private lastVerification: VerifyResult | undefined;
  private verifiedSinceLastWrite = false;
  private fixAttempts = 0;
  private stopReason: SessionStatus | undefined;

  constructor(private readonly options: SessionOptions) {
    this.log = options.logger ?? new Logger();
  }

  private get root(): string {
    return this.options.changes.root;
  }

  private get maxFix(): number {
    return this.options.agent.maxFixAttempts;
  }

  async getProfile(keywords: string[] = []): Promise<ProjectProfile> {
    if (!this.profile || keywords.length > 0) {
      this.profile = await inspectProject(this.root, { focusDir: this.options.into, keywords });
    }
    return this.profile;
  }

  private async verifyCommand(): Promise<string | undefined> {
    if (this.options.verifyCommand === null) return undefined;
    if (this.options.verifyCommand) return this.options.verifyCommand;
    return (await this.getProfile()).verifyCommand;
  }

  /** Commit staged changes (approval + backups) and run verification. */
  async commitAndVerify(label: string): Promise<{ text: string; result?: VerifyResult; rejected?: boolean }> {
    if (this.options.dryRun) {
      return { text: 'Dry-run: nothing was written and verification was skipped. Call finish when the staged files are complete.' };
    }
    if (this.options.changes.hasPending()) {
      const pending = this.options.changes.pending();
      const approved = await this.options.approve(pending, this.options.changes.diff());
      if (!approved) {
        this.stopReason = 'rejected';
        return { text: 'The user rejected the changes. Stop and call finish.', rejected: true };
      }
      const manifest = await this.options.changes.commit(label);
      if (manifest) this.log.success(`wrote ${pending.length} file(s); backup ${manifest.id}`);
    }
    const command = await this.verifyCommand();
    if (!command) {
      this.verifiedSinceLastWrite = true;
      return { text: 'No verification command is configured for this project; files were written. Call finish.' };
    }
    this.log.info(`  $ ${command}`);
    const result = await runVerification(command, this.root, this.options.agent.verifyTimeoutSec);
    this.lastVerification = result;
    this.verifiedSinceLastWrite = true;
    if (result.ok) {
      this.log.success(`verification passed in ${(result.durationMs / 1000).toFixed(1)}s`);
      return { text: `Verification PASSED (${command}).`, result };
    }
    this.fixAttempts += 1;
    const remaining = this.maxFix - this.fixAttempts + 1;
    this.log.warn(`verification failed (exit ${result.exitCode}${result.timedOut ? ', timed out' : ''}); fix attempt ${this.fixAttempts}/${this.maxFix}`);
    if (this.fixAttempts > this.maxFix) {
      this.stopReason = 'verification_failed';
      return { text: `Verification FAILED and the fix budget (${this.maxFix}) is exhausted. Call finish.\n\n${result.output}`, result };
    }
    return {
      text: `Verification FAILED (${command}, exit ${result.exitCode}). Fix attempts remaining: ${remaining}.
Fix only the files you wrote, rewrite them with write_adapted_file, then call run_verification again.

${truncateMiddle(result.output, 8000)}`,
      result,
    };
  }

  private async handleTool(call: ToolCall): Promise<ToolOutcome> {
    const args = call.arguments ?? {};
    const str = (key: string) => (typeof args[key] === 'string' ? (args[key] as string) : undefined);
    switch (call.name) {
      case 'inspect_target': {
        const keywords = Array.isArray(args.keywords) ? (args.keywords as unknown[]).map(String) : [];
        const profile = await this.getProfile(keywords);
        return { content: JSON.stringify(profile, null, 2) };
      }
      case 'list_target_files': {
        const dir = str('dir') ?? '.';
        const base = await this.options.changes.guard.resolve(dir);
        const files = await walkFiles(base, { maxFiles: 2000 });
        const contains = str('contains');
        const filtered = files
          .map((f) => this.options.changes.guard.relative(path.join(base, f)))
          .filter((f) => !contains || f.includes(contains));
        return { content: filtered.slice(0, 200).join('\n') + (filtered.length > 200 ? `\n… ${filtered.length - 200} more` : '') };
      }
      case 'read_target_file': {
        const rel = str('path');
        if (!rel) return { content: 'Error: path is required' };
        const text = await this.options.changes.read(rel);
        const normalized = this.options.changes.guard.relative(await this.options.changes.guard.resolve(rel));
        if (text === null) return { content: `File not found: ${normalized}` };
        this.readPaths.add(normalized);
        const lines = text.split('\n');
        const start = Math.max(1, Number(args.start_line ?? 1));
        const end = Math.min(lines.length, Number(args.end_line ?? Math.min(lines.length, start + 399)));
        const body = lines
          .slice(start - 1, end)
          .map((l, i) => `${String(start + i).padStart(4)}| ${l}`)
          .join('\n');
        return { content: `${normalized} (lines ${start}-${end} of ${lines.length})\n${truncateMiddle(body, 30_000)}` };
      }
      case 'search_patterns': {
        const hits = searchIndex(this.options.index, str('query') ?? '', { language: str('language') }, 5);
        return {
          content: hits.length
            ? hits.map((h) => `${h.entry.id} (score ${h.score}) – ${h.entry.title} [${h.entry.language}${h.entry.framework ? '/' + h.entry.framework : ''}]`).join('\n')
            : 'No matching patterns.',
        };
      }
      case 'read_pattern': {
        const id = str('id');
        if (!id) return { content: 'Error: id is required' };
        const pattern = await loadPatternById(this.options.index, id);
        this.patternsRead.set(id, pattern);
        return { content: renderPatternForModel(pattern) };
      }
      case 'write_adapted_file': {
        const rel = str('path');
        const content = str('content');
        if (!rel || content === undefined) return { content: 'Error: path and content are required' };
        const abs = await this.options.changes.guard.resolveForWrite(rel);
        const normalized = this.options.changes.guard.relative(abs);
        const leftovers = findPlaceholders(content);
        if (leftovers.length > 0) {
          return { content: `Rejected: unresolved placeholders ${leftovers.map((p) => `{{${p}}}`).join(', ')}. Replace them and write again.` };
        }
        const existing = await this.options.changes.read(normalized);
        if (existing !== null && !this.readPaths.has(normalized)) {
          return { content: `Rejected: ${normalized} already exists. Read it with read_target_file first, then write the full updated content.` };
        }
        const max = this.options.maxFilesPerRun ?? 12;
        const alreadyStaged = this.options.changes.pending().some((c) => c.path === normalized);
        if (!alreadyStaged && this.options.changes.pending().length >= max) {
          return { content: `Rejected: a single run may touch at most ${max} files.` };
        }
        const { change, diff } = await this.options.changes.stage(normalized, content.endsWith('\n') ? content : content + '\n');
        this.readPaths.add(normalized);
        this.verifiedSinceLastWrite = false;
        const stats = diffStats(change.before, change.after);
        this.log.info(`  ${change.before === null ? 'new' : 'edit'} ${normalized} (+${stats.added} -${stats.removed})${str('reason') ? ' – ' + str('reason') : ''}`);
        return { content: `Staged ${normalized} (+${stats.added} -${stats.removed}).\n${truncateMiddle(diff, 4000)}` };
      }
      case 'run_verification': {
        const outcome = await this.commitAndVerify('agent: run_verification');
        return { content: outcome.text };
      }
      case 'finish': {
        const followUps = Array.isArray(args.follow_ups) ? (args.follow_ups as unknown[]).map(String) : [];
        return { content: 'ok', finished: { summary: str('summary') ?? '', followUps } };
      }
      default:
        return { content: `Unknown tool "${call.name}". Available: ${AGENT_TOOL_NAMES.join(', ')}` };
    }
  }

  /** Run the loop. `task` is the user-turn describing what to integrate. */
  async run(task: string, seed: ChatMessage[] = []): Promise<SessionResult> {
    const { provider, agent } = this.options;
    const messages: ChatMessage[] = [{ role: 'system', content: APPLY_SYSTEM_PROMPT }, ...seed, { role: 'user', content: task }];
    let summary = '';
    let followUps: string[] = [];
    let iterations = 0;
    let nudges = 0;
    let writeNudges = 0;
    // Small local models often read the pattern and then answer in prose (or call finish)
    // without ever writing a file. Push back once with a concrete instruction.
    const writeReminder = () =>
      `You read ${[...this.patternsRead.keys()].join(', ')} but have not written any file yet. ` +
      'Call write_adapted_file now with the path and the COMPLETE adapted content of each file ' +
      '(one call per file, no placeholders left), then call run_verification, then finish.';
    const shouldPushToWrite = () => this.patternsRead.size > 0 && !this.anythingWritten() && writeNudges < 1;

    while (iterations < agent.maxIterations && !this.stopReason) {
      iterations += 1;
      const response = await provider.chat(messages, { tools: AGENT_TOOLS });
      let calls = response.toolCalls;
      if (calls.length === 0) {
        const fallback = parseTextToolCall(response.content, AGENT_TOOL_NAMES);
        if (fallback) calls = [fallback];
      }
      messages.push({ role: 'assistant', content: response.content, toolCalls: calls });

      if (calls.length === 0) {
        this.log.step(iterations, agent.maxIterations, 'model replied without a tool call');
        if (shouldPushToWrite()) {
          writeNudges += 1;
          messages.push({ role: 'user', content: writeReminder() });
          continue;
        }
        if (nudges++ >= 1) break;
        messages.push({ role: 'user', content: 'Use the tools. Continue with the next step, or call finish if you are done.' });
        continue;
      }

      let finished: ToolOutcome['finished'];
      for (const call of calls) {
        this.log.step(iterations, agent.maxIterations, call.name, describeArgs(call));
        let outcome: ToolOutcome;
        try {
          outcome = await this.handleTool(call);
        } catch (error) {
          const prefix = error instanceof PathGuardError ? 'Blocked by path guard' : 'Tool error';
          this.log.warn(`${prefix}: ${(error as Error).message}`);
          outcome = { content: `${prefix}: ${(error as Error).message}` };
        }
        messages.push({ role: 'tool', toolCallId: call.id, name: call.name, content: outcome.content });
        if (outcome.finished) finished = outcome.finished;
        if (this.stopReason) break;
      }
      if (this.stopReason) break;

      if (finished && shouldPushToWrite()) {
        writeNudges += 1;
        this.log.info('  finish requested before any file was written → asking the model to write the files');
        messages.push({ role: 'user', content: writeReminder() });
        continue;
      }

      if (finished) {
        summary = finished.summary;
        followUps = finished.followUps;
        // Harness-driven self-check: never finish with unverified changes.
        if (!this.options.dryRun && (this.options.changes.hasPending() || !this.verifiedSinceLastWrite) && this.anythingWritten()) {
          this.log.info('  finish requested with unverified changes → running verification');
          const outcome = await this.commitAndVerify('agent: finish');
          if (outcome.result && !outcome.result.ok && !this.stopReason) {
            messages.push({ role: 'user', content: outcome.text });
            continue;
          }
        }
        break;
      }
    }

    let status: SessionStatus;
    if (this.stopReason) status = this.stopReason;
    else if (!this.anythingWritten()) {
      status = 'no_changes';
      // Do not echo a model claim like "added X" when nothing was written.
      if (summary) summary = `nothing was written (model said: ${summary})`;
    }
    else if (this.options.dryRun) status = 'dry-run';
    else if (this.options.changes.hasPending() || (this.lastVerification && !this.lastVerification.ok)) {
      status = iterations >= agent.maxIterations ? 'max_iterations' : 'verification_failed';
    } else if (!summary && iterations >= agent.maxIterations) status = 'max_iterations';
    else status = 'applied';

    return {
      status,
      summary,
      followUps,
      iterations,
      fixAttempts: this.fixAttempts,
      verification: this.lastVerification,
      backups: this.options.changes.committedBackups(),
      patternIds: [...this.patternsRead.keys()],
      transcript: messages,
    };
  }

  private anythingWritten(): boolean {
    return this.options.changes.hasPending() || this.options.changes.committedBackups().length > 0;
  }
}

function describeArgs(call: ToolCall): string {
  const a = call.arguments ?? {};
  if (typeof a.path === 'string') return a.path;
  if (typeof a.id === 'string') return a.id;
  if (typeof a.query === 'string') return `"${a.query}"`;
  if (Array.isArray(a.keywords)) return (a.keywords as unknown[]).join(', ');
  return '';
}

export function renderPatternForModel(pattern: LoadedPattern): string {
  const m = pattern.meta;
  const parts = [
    `# ${m.title} (${m.id} v${m.version})`,
    `language: ${m.language}${m.framework ? ` / ${m.framework}` : ''}`,
    m.description,
    m.dependencies.length ? `dependencies: ${m.dependencies.join(', ')}` : '',
    m.when_to_use.length ? `when to use:\n- ${m.when_to_use.join('\n- ')}` : '',
    m.when_not_to_use.length ? `when NOT to use:\n- ${m.when_not_to_use.join('\n- ')}` : '',
    m.placeholders.length
      ? `placeholders:\n${m.placeholders.map((p) => `- {{${p.name}}}: ${p.description}${p.default !== undefined ? ` (default: ${p.default})` : ''}`).join('\n')}\n- {{NAMESPACE}}, {{ROOT_NAMESPACE}}, {{PROJECT_NAME}} are derived from the destination`
      : '',
    m.adaptation_notes.length ? `adaptation notes:\n- ${m.adaptation_notes.join('\n- ')}` : '',
    pattern.doc ? `## Documentation\n${truncateMiddle(pattern.doc, 6000)}` : '',
    ...pattern.files.map((f) => `## Template ${f.source} → suggested target ${f.target}\n\`\`\`\n${f.content}\n\`\`\``),
  ];
  return parts.filter(Boolean).join('\n\n');
}
