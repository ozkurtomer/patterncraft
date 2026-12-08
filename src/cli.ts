#!/usr/bin/env node
import { promises as fs } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { Command, Option } from 'commander';
import { applyPattern, type ApplyResult } from './agent/apply.js';
import { extractPattern } from './agent/extract.js';
import type { Approver } from './agent/session.js';
import { defaultConfigYaml, loadConfig, patterncraftHome, type ConfigOverrides, type PatterncraftConfig } from './config.js';
import { buildIndex, loadOrBuildIndex, loadPatternById } from './library/indexer.js';
import { searchIndex } from './library/search.js';
import { parseVarAssignments } from './library/template.js';
import { createProvider } from './llm/factory.js';
import { color, logger } from './logger.js';
import { startMcpServer } from './mcp/server.js';
import { findProjectRoot, inspectProject } from './project/inspect.js';
import { listBackups, rollback } from './safety/changeset.js';
import { exists } from './util/fs.js';

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));

async function packageVersion(): Promise<string> {
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')) as { version: string };
    return pkg.version;
  } catch {
    return '0.0.0';
  }
}

interface LlmFlags {
  provider?: 'ollama' | 'openai' | 'anthropic';
  model?: string;
  baseUrl?: string;
  maxIterations?: string;
}

function overridesFrom(flags: LlmFlags): ConfigOverrides {
  return {
    llm: { provider: flags.provider, model: flags.model, baseUrl: flags.baseUrl },
    agent: { maxIterations: flags.maxIterations ? Number(flags.maxIterations) : undefined },
  };
}

function llmOptions(cmd: Command): Command {
  return cmd
    .addOption(new Option('--provider <name>', 'LLM provider').choices(['ollama', 'openai', 'anthropic']))
    .option('--model <model>', 'model name, e.g. qwen2.5-coder:14b, gpt-4.1, claude-sonnet-5-5')
    .option('--base-url <url>', 'provider base URL')
    .option('--no-llm', 'do not call any LLM (template / heuristic mode)');
}

/** Interactive approval: shows the diff, asks y / n / a(ll). */
function interactiveApprover(autoYes: boolean): Approver {
  let approveAll = autoYes;
  return async (changes, diff) => {
    logger.info('');
    logger.info(color.bold(`Proposed changes (${changes.length} file${changes.length === 1 ? '' : 's'}):`));
    logger.diff(diff);
    if (approveAll) return true;
    if (!process.stdin.isTTY) {
      logger.error('No TTY to ask for approval. Re-run with --yes, or use --dry-run to only preview.');
      return false;
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    try {
      const answer = (await rl.question(color.bold('Write these files? A backup is kept. [y]es / [n]o / [a]lways: '))).trim().toLowerCase();
      if (answer === 'a' || answer === 'always') {
        approveAll = true;
        return true;
      }
      return answer === 'y' || answer === 'yes';
    } finally {
      rl.close();
    }
  };
}

function printApplyResult(result: ApplyResult): void {
  logger.info('');
  const statusColor = result.status === 'applied' || result.status === 'dry-run' ? color.green : color.yellow;
  logger.info(`${color.bold('status:')} ${statusColor(result.status)}  ${color.dim(`(mode ${result.mode}, ${result.iterations} iterations, ${result.fixAttempts} fix attempts)`)}`);
  if (result.patternId) logger.info(`${color.bold('pattern:')} ${result.patternId}`);
  for (const f of result.files) {
    logger.info(`  ${f.created ? color.green('A') : color.yellow('M')} ${f.path} ${color.dim(`+${f.added} -${f.removed}`)}`);
  }
  if (result.status === 'dry-run' && result.diff) logger.diff(result.diff);
  if (result.verification) {
    logger.info(`${color.bold('verify:')} ${result.verification.command} → ${result.verification.ok ? color.green('ok') : color.red(`exit ${result.verification.exitCode}`)}`);
    if (!result.verification.ok) logger.info(color.dim(result.verification.output.split('\n').slice(-30).join('\n')));
  }
  if (result.summary) logger.info(`${color.bold('summary:')} ${result.summary}`);
  for (const f of result.followUps) logger.info(`  • ${f}`);
  if (result.planId) {
    logger.info(`${color.bold('plan saved:')} ${result.planId}  → apply with: patterncraft add --plan ${result.planId} --into <same dir>`);
  }
  if (result.backups.length) logger.info(color.dim(`backups: ${result.backups.join(', ')}  (undo: patterncraft rollback --root "${result.root}")`));
  if (result.status === 'not_found' || result.candidates.length > 1) {
    for (const c of result.candidates) logger.info(color.dim(`  candidate ${c.id} (score ${c.score}) ${c.title}`));
  }
}

async function copyDir(from: string, to: string): Promise<number> {
  let copied = 0;
  await fs.mkdir(to, { recursive: true });
  for (const entry of await fs.readdir(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) copied += await copyDir(src, dest);
    else if (!(await exists(dest))) {
      await fs.copyFile(src, dest);
      copied++;
    }
  }
  return copied;
}

async function main(): Promise<void> {
  const version = await packageVersion();
  const program = new Command();
  program
    .name('patterncraft')
    .description('Agentic snippet & pattern assistant: index, adapt, verify and extract your own code patterns.')
    .version(version)
    .option('-v, --verbose', 'debug logging')
    .option('-q, --quiet', 'only errors')
    .hook('preAction', (cmd) => {
      const opts = cmd.opts<{ verbose?: boolean; quiet?: boolean }>();
      if (opts.verbose) logger.setLevel('debug');
      if (opts.quiet) logger.setLevel('error');
    });

  program
    .command('init')
    .description('create ~/.patterncraft (config + library); optionally add the example patterns or Claude Code files')
    .option('--with-examples', 'copy the bundled example patterns into your library')
    .option('--claude [projectDir]', 'install the Claude Code skill and .mcp.json into a project (default: cwd)')
    .option('--force', 'overwrite an existing config.yaml')
    .action(async (opts: { withExamples?: boolean; claude?: string | boolean; force?: boolean }) => {
      const home = patterncraftHome();
      await fs.mkdir(path.join(home, 'library'), { recursive: true });
      const configPath = path.join(home, 'config.yaml');
      if (!(await exists(configPath)) || opts.force) {
        await fs.writeFile(configPath, defaultConfigYaml(home), 'utf8');
        logger.success(`wrote ${configPath}`);
      } else {
        logger.info(`config exists: ${configPath}`);
      }
      const config = await loadConfig();
      if (opts.withExamples) {
        const n = await copyDir(path.join(PACKAGE_ROOT, 'examples', 'library'), config.library[0]!);
        logger.success(`copied ${n} example file(s) into ${config.library[0]}`);
      }
      if (opts.claude) {
        const projectDir = path.resolve(typeof opts.claude === 'string' ? opts.claude : process.cwd());
        const n = await copyDir(path.join(PACKAGE_ROOT, 'skills', 'patterncraft'), path.join(projectDir, '.claude', 'skills', 'patterncraft'));
        const mcpPath = path.join(projectDir, '.mcp.json');
        let mcp: { mcpServers?: Record<string, unknown> } = {};
        if (await exists(mcpPath)) mcp = JSON.parse(await fs.readFile(mcpPath, 'utf8')) as typeof mcp;
        mcp.mcpServers = { ...(mcp.mcpServers ?? {}), patterncraft: { command: 'patterncraft', args: ['mcp'] } };
        await fs.writeFile(mcpPath, JSON.stringify(mcp, null, 2) + '\n', 'utf8');
        logger.success(`installed skill (${n} file(s)) and MCP entry into ${projectDir}`);
      }
      const index = await buildIndex(config.library, config.indexPath);
      logger.success(`indexed ${index.entries.length} pattern(s) → ${config.indexPath}`);
    });

  program
    .command('index')
    .description('scan the library folders and rebuild index.json')
    .option('--json', 'print the index summary as JSON')
    .action(async (opts: { json?: boolean }) => {
      const config = await loadConfig();
      const index = await buildIndex(config.library, config.indexPath);
      if (opts.json) {
        process.stdout.write(JSON.stringify({ patterns: index.entries.map((e) => e.id), issues: index.issues }, null, 2) + '\n');
        return;
      }
      for (const e of index.entries) logger.info(`  ${color.bold(e.id)} ${color.dim(`[${e.language}${e.framework ? '/' + e.framework : ''}]`)} ${e.title}`);
      for (const issue of index.issues) logger.warn(`${issue.dir}: ${issue.message}`);
      logger.success(`${index.entries.length} pattern(s) indexed from ${config.library.join(', ')}`);
    });

  program
    .command('search')
    .description('search your pattern library')
    .argument('<query...>')
    .option('-l, --language <language>')
    .option('-f, --framework <framework>')
    .option('-t, --tag <tags...>')
    .option('-n, --limit <n>', 'max results', '10')
    .option('--json')
    .action(async (query: string[], opts: { language?: string; framework?: string; tag?: string[]; limit: string; json?: boolean }) => {
      const config = await loadConfig();
      const index = await loadOrBuildIndex(config.library, config.indexPath);
      const hits = searchIndex(index, query.join(' '), { language: opts.language, framework: opts.framework, tags: opts.tag }, Number(opts.limit));
      if (opts.json) {
        process.stdout.write(JSON.stringify(hits.map((h) => ({ id: h.entry.id, title: h.entry.title, score: h.score, tags: h.entry.tags })), null, 2) + '\n');
        return;
      }
      if (hits.length === 0) {
        logger.warn('no matches');
        return;
      }
      for (const h of hits) {
        logger.info(`${color.bold(h.entry.id)} ${color.dim(`(${h.score})`)}  ${h.entry.title}  ${color.cyan(`[${h.entry.language}${h.entry.framework ? '/' + h.entry.framework : ''}]`)}`);
        if (h.entry.when_to_use[0]) logger.info(color.dim(`    ↳ ${h.entry.when_to_use[0]}`));
      }
    });

  program
    .command('show')
    .description('print a pattern (meta, docs, templates)')
    .argument('<id>')
    .action(async (id: string) => {
      const config = await loadConfig();
      const index = await loadOrBuildIndex(config.library, config.indexPath);
      const pattern = await loadPatternById(index, id);
      process.stdout.write(`${pattern.dir}\n\n`);
      const { renderPatternForModel } = await import('./agent/session.js');
      process.stdout.write(renderPatternForModel(pattern) + '\n');
    });

  program
    .command('inspect')
    .description('analyse a target project (stack, style, namespace, verification command) and print JSON')
    .argument('[dir]', 'folder inside the project', '.')
    .option('-k, --keywords <words...>', 'find similar files for these words')
    .action(async (dir: string, opts: { keywords?: string[] }) => {
      const focus = path.resolve(dir);
      const root = await findProjectRoot(focus);
      const profile = await inspectProject(root, { focusDir: focus, keywords: opts.keywords });
      process.stdout.write(JSON.stringify(profile, null, 2) + '\n');
    });

  llmOptions(
    program
      .command('add')
      .description('adapt a pattern to a project and write it (agent loop with self-healing verification)')
      .argument('[pattern]', 'pattern id or description, e.g. "retry client"')
      .requiredOption('-i, --into <dir>', 'destination folder inside the target project')
      .option('-r, --root <dir>', 'project root (default: detected from --into)')
      .option('--dry-run', 'stage and show the diff only; saves a plan you can apply later')
      .option('--plan <id>', 'apply a saved dry-run plan')
      .option('-y, --yes', 'write without asking for confirmation')
      .option('-s, --set <assignments...>', 'placeholder values NAME=value')
      .option('--verify <command>', 'override the verification command')
      .option('--no-verify', 'skip verification')
      .option('--instructions <text>', 'extra instructions for the agent')
      .option('--max-iterations <n>', 'agent loop step limit')
      .option('--json', 'print the result as JSON on stdout'),
  ).action(async (patternArg: string | undefined, opts: LlmFlags & {
    into: string;
    root?: string;
    dryRun?: boolean;
    plan?: string;
    yes?: boolean;
    set?: string[];
    verify?: string | boolean;
    instructions?: string;
    llm?: boolean;
    json?: boolean;
  }) => {
    if (!patternArg && !opts.plan) throw new Error('Give a pattern id/description, or --plan <id>.');
    const config = await loadConfig(overridesFrom(opts));
    const provider = opts.llm === false ? undefined : createProvider(config.llm);
    if (provider) logger.info(color.dim(`llm: ${provider.name} / ${provider.model}`));
    const result = await applyPattern(
      config,
      provider,
      {
        pattern: patternArg ?? '',
        into: opts.into,
        root: opts.root,
        dryRun: Boolean(opts.dryRun),
        planId: opts.plan,
        vars: parseVarAssignments(opts.set),
        verifyCommand: opts.verify === false ? null : typeof opts.verify === 'string' ? opts.verify : undefined,
        instructions: opts.instructions,
        approve: interactiveApprover(Boolean(opts.yes)),
      },
      logger,
    );
    if (opts.json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    else printApplyResult(result);
    if (!['applied', 'dry-run'].includes(result.status)) process.exitCode = 2;
  });

  llmOptions(
    program
      .command('extract')
      .description('turn a file (or a line range) into a reusable pattern in your library')
      .argument('<file>')
      .option('--lines <range>', 'only these lines, e.g. 10-80')
      .option('--id <id>', 'pattern id (kebab-case)')
      .option('--title <title>')
      .option('-t, --tag <tags...>')
      .option('--library <dir>', 'library folder to save into (default: first configured)')
      .option('--dry-run', 'print the generated pattern without saving')
      .option('--force', 'overwrite an existing pattern with the same id')
      .option('--json'),
  ).action(async (file: string, opts: LlmFlags & {
    lines?: string;
    id?: string;
    title?: string;
    tag?: string[];
    library?: string;
    dryRun?: boolean;
    force?: boolean;
    llm?: boolean;
    json?: boolean;
  }) => {
    const config = await loadConfig(overridesFrom(opts));
    const provider = opts.llm === false ? undefined : createProvider(config.llm);
    const result = await extractPattern(
      config,
      provider,
      { file, lines: opts.lines, id: opts.id, title: opts.title, tags: opts.tag, library: opts.library, dryRun: opts.dryRun, force: opts.force },
      logger,
    );
    if (opts.json) {
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
      return;
    }
    const YAML = (await import('yaml')).default;
    logger.info(color.bold(`# ${result.dir}/meta.yaml`));
    logger.info(YAML.stringify(result.meta, { lineWidth: 0 }));
    for (const f of result.files) {
      logger.info(color.bold(`# ${f.path}`));
      logger.info(f.content);
    }
    if (!result.saved) logger.info(color.dim('dry run: nothing saved'));
  });

  program
    .command('rollback')
    .description('undo the latest patterncraft write in a project (or a specific backup)')
    .argument('[backupId]')
    .option('-r, --root <dir>', 'project root', process.cwd())
    .option('--list', 'list backups')
    .action(async (backupId: string | undefined, opts: { root: string; list?: boolean }) => {
      if (opts.list) {
        for (const b of await listBackups(opts.root)) {
          logger.info(`${color.bold(b.id)}  ${b.label}  ${color.dim(`created ${b.created.length}, overwrote ${b.overwritten.length}`)}`);
        }
        return;
      }
      const manifest = await rollback(opts.root, backupId);
      logger.success(`rolled back ${manifest.id}: restored ${manifest.overwritten.length}, removed ${manifest.created.length}`);
    });

  llmOptions(
    program.command('doctor').description('check config, library and LLM connectivity'),
  ).action(async (opts: LlmFlags & { llm?: boolean }) => {
    const config: PatterncraftConfig = await loadConfig(overridesFrom(opts));
    logger.info(`home:      ${config.home}`);
    logger.info(`config:    ${config.configPath} ${(await exists(config.configPath)) ? color.green('found') : color.yellow('missing (run init)')}`);
    for (const lib of config.library) logger.info(`library:   ${lib} ${(await exists(lib)) ? color.green('found') : color.yellow('missing')}`);
    const index = await buildIndex(config.library, config.indexPath);
    logger.info(`patterns:  ${index.entries.length}${index.issues.length ? color.yellow(` (${index.issues.length} issue(s))`) : ''}`);
    for (const issue of index.issues) logger.warn(`${issue.dir}: ${issue.message}`);
    if (opts.llm === false) return;
    const provider = createProvider(config.llm);
    logger.info(`llm:       ${provider.name} / ${provider.model}`);
    const started = Date.now();
    try {
      const reply = await provider.chat([{ role: 'user', content: 'Reply with the single word: pong' }], { maxTokens: 10 });
      logger.success(`llm answered in ${Date.now() - started} ms: ${reply.content.trim().slice(0, 40)}`);
    } catch (error) {
      logger.error(`llm unreachable: ${(error as Error).message}`);
      process.exitCode = 1;
    }
  });

  program
    .command('mcp')
    .description('start the MCP server on stdio (for Claude Code, Claude Desktop, Cursor…)')
    .action(async () => {
      const config = await loadConfig();
      await startMcpServer(config, version);
    });

  await program.parseAsync(process.argv);
}

main().catch((error: unknown) => {
  logger.error((error as Error).message ?? String(error));
  if (process.env.PATTERNCRAFT_LOG === 'debug') console.error(error);
  process.exit(1);
});
