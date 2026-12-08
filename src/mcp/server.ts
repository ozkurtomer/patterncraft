import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { applyPattern } from '../agent/apply.js';
import { extractPattern, savePattern } from '../agent/extract.js';
import { renderPatternForModel } from '../agent/session.js';
import type { PatterncraftConfig } from '../config.js';
import { buildIndex, loadOrBuildIndex, loadPatternById } from '../library/indexer.js';
import { searchIndex } from '../library/search.js';
import { createProvider } from '../llm/factory.js';
import { Logger } from '../logger.js';
import { findProjectRoot, inspectProject } from '../project/inspect.js';
import { runVerification } from '../project/verify.js';
import { ChangeSet, diffStats, rollback } from '../safety/changeset.js';
import { PathGuard } from '../safety/paths.js';

/**
 * MCP server (stdio). Exposes the same core used by the CLI so Claude Code,
 * Claude Desktop, Cursor or any MCP client can search, inspect, apply and
 * extract patterns. Logs go to stderr; stdout carries the protocol only.
 *
 * Two ways for a client to integrate a pattern:
 *   A) "client-driven": inspect_pattern + inspect_target, the client model adapts the
 *      code itself, then write_file (guarded, backed up) + run_verification.
 *   B) "delegated": apply_pattern runs patterncraft's own loop (template or local LLM).
 */

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };

function ok(data: unknown): ToolResult {
  return { content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] };
}

function fail(error: unknown): ToolResult {
  return { content: [{ type: 'text', text: `Error: ${(error as Error).message ?? String(error)}` }], isError: true };
}

async function safely(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (error) {
    return fail(error);
  }
}

async function resolveRoot(root: string | undefined, focus?: string): Promise<string> {
  if (root) return path.resolve(root);
  return findProjectRoot(focus ? path.resolve(focus) : process.cwd());
}

export function createMcpServer(config: PatterncraftConfig, version: string): McpServer {
  const server = new McpServer({ name: 'patterncraft', version });
  const logger = new Logger('error');

  server.registerTool(
    'search_patterns',
    {
      title: 'Search patterns',
      description: 'Search the personal pattern/snippet library (BM25 over id, title, tags, docs). Use before writing utility code from scratch.',
      inputSchema: {
        query: z.string().describe('What you need, e.g. "retry http client" or "hata yönetimi"'),
        language: z.string().optional(),
        framework: z.string().optional(),
        tags: z.array(z.string()).optional(),
        limit: z.number().int().min(1).max(25).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ query, language, framework, tags, limit }) =>
      safely(async () => {
        const index = await loadOrBuildIndex(config.library, config.indexPath);
        const hits = searchIndex(index, query, { language, framework, tags }, limit ?? 8);
        return ok(
          hits.map((h) => ({
            id: h.entry.id,
            title: h.entry.title,
            score: h.score,
            language: h.entry.language,
            framework: h.entry.framework,
            tags: h.entry.tags,
            when_to_use: h.entry.when_to_use,
            when_not_to_use: h.entry.when_not_to_use,
          })),
        );
      }),
  );

  server.registerTool(
    'inspect_pattern',
    {
      title: 'Inspect pattern',
      description: 'Return a pattern: metadata, docs, placeholders, adaptation notes and all template files.',
      inputSchema: { id: z.string() },
      annotations: { readOnlyHint: true },
    },
    async ({ id }) =>
      safely(async () => {
        const index = await loadOrBuildIndex(config.library, config.indexPath);
        return ok(renderPatternForModel(await loadPatternById(index, id)));
      }),
  );

  server.registerTool(
    'inspect_target',
    {
      title: 'Inspect target project',
      description:
        'Analyse a project: stacks (.NET/Angular/Expo/Node…), manifests, tree, style (indent, namespaces, naming language, logging, error handling), suggested namespace for a folder, similar files and the verification command.',
      inputSchema: {
        root: z.string().optional().describe('Project root (absolute). Defaults to the detected root of focus_dir or the server cwd.'),
        focus_dir: z.string().optional().describe('Destination folder, absolute or relative to root.'),
        keywords: z.array(z.string()).optional().describe('Words used to find similar files.'),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ root, focus_dir, keywords }) =>
      safely(async () => {
        const resolved = await resolveRoot(root, focus_dir);
        return ok(await inspectProject(resolved, { focusDir: focus_dir ? path.resolve(resolved, focus_dir) : undefined, keywords }));
      }),
  );

  server.registerTool(
    'apply_pattern',
    {
      title: 'Apply pattern',
      description:
        'Integrate a pattern into a project. mode "template" renders placeholders + namespace (no LLM); mode "agent" runs the local/API LLM loop with self-healing verification. dry_run=true (default) returns the diff and a plan_id; call again with plan_id and dry_run=false to write exactly that plan (with backups) and verify.',
      inputSchema: {
        pattern: z.string().describe('Pattern id or search query'),
        into: z.string().describe('Destination folder (absolute, or relative to root)'),
        root: z.string().optional(),
        mode: z.enum(['template', 'agent']).optional(),
        dry_run: z.boolean().optional(),
        plan_id: z.string().optional(),
        vars: z.record(z.string(), z.string()).optional().describe('Placeholder values, e.g. {"SERVICE_NAME":"Nabiz.Api"}'),
        instructions: z.string().optional(),
        skip_verify: z.boolean().optional(),
      },
    },
    async (args) =>
      safely(async () => {
        const root = await resolveRoot(args.root, args.root ? undefined : args.into);
        const into = path.resolve(root, args.into);
        const provider = args.mode === 'agent' ? createProvider(config.llm) : undefined;
        const result = await applyPattern(
          config,
          provider,
          {
            pattern: args.pattern,
            into,
            root,
            dryRun: args.plan_id ? false : args.dry_run ?? true,
            planId: args.plan_id,
            vars: args.vars,
            instructions: args.instructions,
            verifyCommand: args.skip_verify ? null : undefined,
            approve: async () => true,
          },
          logger,
        );
        return ok(result);
      }),
  );

  server.registerTool(
    'write_file',
    {
      title: 'Write file (guarded)',
      description:
        'Write one file inside the project root with path-traversal protection and an automatic backup (undo with rollback). Returns the diff. dry_run=true only previews.',
      inputSchema: {
        root: z.string().describe('Project root (absolute)'),
        path: z.string().describe('File path relative to root'),
        content: z.string(),
        dry_run: z.boolean().optional(),
      },
      annotations: { destructiveHint: true },
    },
    async ({ root, path: rel, content, dry_run }) =>
      safely(async () => {
        const changes = new ChangeSet(new PathGuard(root));
        const { change, diff } = await changes.stage(rel, content);
        const stats = diffStats(change.before, change.after);
        if (dry_run) return ok({ path: change.path, created: change.before === null, ...stats, diff });
        const manifest = await changes.commit(`mcp write_file ${change.path}`);
        return ok({ path: change.path, created: change.before === null, ...stats, backup: manifest?.id ?? null, diff });
      }),
  );

  server.registerTool(
    'run_verification',
    {
      title: 'Run verification',
      description:
        'Run the project verification command (dotnet build / tsc --noEmit / npm run typecheck…, detected or from .patterncraft.yaml). Returns exit code and output.',
      inputSchema: {
        root: z.string().describe('Project root (absolute)'),
        focus_dir: z.string().optional().describe('Folder whose nearest project should be built'),
      },
    },
    async ({ root, focus_dir }) =>
      safely(async () => {
        const profile = await inspectProject(root, { focusDir: focus_dir ? path.resolve(root, focus_dir) : undefined });
        if (!profile.verifyCommand) return ok({ ok: true, note: 'No verification command detected. Add `verify: <cmd>` to .patterncraft.yaml.' });
        const result = await runVerification(profile.verifyCommand, profile.root, config.agent.verifyTimeoutSec);
        return ok(result);
      }),
  );

  server.registerTool(
    'extract_pattern',
    {
      title: 'Extract pattern',
      description:
        'Turn a source file (or line range) into a reusable library pattern with meta.yaml. use_llm=true uses the configured LLM; otherwise heuristic. Secrets are redacted before any model call. dry_run returns the preview.',
      inputSchema: {
        file: z.string(),
        lines: z.string().optional().describe('e.g. "10-80"'),
        id: z.string().optional(),
        title: z.string().optional(),
        tags: z.array(z.string()).optional(),
        use_llm: z.boolean().optional(),
        dry_run: z.boolean().optional(),
        force: z.boolean().optional(),
      },
    },
    async (args) =>
      safely(async () => {
        const provider = args.use_llm ? createProvider(config.llm) : undefined;
        return ok(
          await extractPattern(config, provider, {
            file: args.file,
            lines: args.lines,
            id: args.id,
            title: args.title,
            tags: args.tags,
            dryRun: args.dry_run,
            force: args.force,
          }, logger),
        );
      }),
  );

  server.registerTool(
    'save_pattern',
    {
      title: 'Save pattern',
      description:
        'Save a pattern you generalised yourself: meta (id, title, tags, language, framework, dependencies, when_to_use, when_not_to_use, placeholders, adaptation_notes), files and README. Re-indexes the library.',
      inputSchema: {
        meta: z.record(z.string(), z.unknown()),
        files: z.array(z.object({ name: z.string(), target: z.string(), content: z.string() })).min(1),
        readme: z.string().optional(),
        force: z.boolean().optional(),
      },
    },
    async (args) => safely(async () => ok(await savePattern(config, args))),
  );

  server.registerTool(
    'reindex_library',
    {
      title: 'Rebuild index',
      description: 'Rescan the library folders and rebuild index.json.',
      inputSchema: {},
    },
    async () =>
      safely(async () => {
        const index = await buildIndex(config.library, config.indexPath);
        return ok({ patterns: index.entries.length, issues: index.issues, libraries: index.libraries });
      }),
  );

  server.registerTool(
    'rollback',
    {
      title: 'Rollback',
      description: 'Undo the latest (or a given) patterncraft write in a project: restore overwritten files and delete created ones.',
      inputSchema: { root: z.string(), backup_id: z.string().optional() },
      annotations: { destructiveHint: true },
    },
    async ({ root, backup_id }) => safely(async () => ok(await rollback(root, backup_id))),
  );

  return server;
}

export async function startMcpServer(config: PatterncraftConfig, version: string): Promise<void> {
  const server = createMcpServer(config, version);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write(`patterncraft MCP server ${version} ready (libraries: ${config.library.join(', ')})\n`);
}
