import { promises as fs } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyPattern } from '../src/agent/apply.js';
import { IntegrationSession, type SessionOptions } from '../src/agent/session.js';
import { buildIndex } from '../src/library/indexer.js';
import { ChangeSet } from '../src/safety/changeset.js';
import { PathGuard } from '../src/safety/paths.js';
import {
  EXAMPLES,
  ScriptedProvider,
  call,
  lastToolResult,
  makeDotnetProject,
  makeNodeProject,
  silent,
  tempDir,
  testConfig,
  turn,
} from './helpers.js';

const VERIFY = `node -e "process.exit(require('fs').readFileSync('src/retry.ts','utf8').includes('BROKEN')?1:0)"`;
const GOOD = 'export const retry = 1;\n';
const BROKEN = 'export const retry = BROKEN;\n';

async function session(provider: ScriptedProvider, overrides: Partial<SessionOptions> = {}) {
  const root = await makeNodeProject();
  const index = await buildIndex([EXAMPLES], path.join(await tempDir(), 'index.json'));
  const changes = new ChangeSet(new PathGuard(root));
  const s = new IntegrationSession({
    provider,
    index,
    changes,
    into: path.join(root, 'src'),
    agent: { maxIterations: 8, maxFixAttempts: 3, verifyTimeoutSec: 30 },
    dryRun: false,
    verifyCommand: VERIFY,
    approve: async () => true,
    logger: silent,
    ...overrides,
  });
  return { root, s, changes };
}

describe('IntegrationSession (agent loop)', () => {
  it('discovers, writes, fails verification, self-heals and finishes', async () => {
    const provider = new ScriptedProvider([
      turn(call('inspect_target', { keywords: ['retry'] })),
      turn(call('read_pattern', { id: 'angular-api-interceptor' })),
      turn(call('write_adapted_file', { path: 'src/retry.ts', content: BROKEN })),
      turn(call('run_verification')),
      turn(call('write_adapted_file', { path: 'src/retry.ts', content: GOOD })),
      turn(call('run_verification')),
      turn(call('finish', { summary: 'added retry', follow_ups: ['register it'] })),
    ]);
    const { root, s } = await session(provider);
    const result = await s.run('integrate retry');

    expect(result.status).toBe('applied');
    expect(result.fixAttempts).toBe(1);
    expect(result.iterations).toBe(7);
    expect(result.backups).toHaveLength(2);
    expect(result.verification?.ok).toBe(true);
    expect(result.followUps).toEqual(['register it']);
    expect(result.patternIds).toEqual(['angular-api-interceptor']);
    expect(await fs.readFile(path.join(root, 'src/retry.ts'), 'utf8')).toBe(GOOD);
    // The model saw the project profile and the failing verification output.
    expect(provider.seen[1]!.some((m) => m.role === 'tool' && m.content.includes('"angular"'))).toBe(true);
    expect(lastToolResult(provider.seen[4]!)).toMatch(/Verification FAILED .*Fix attempts remaining: 3/s);
  });

  it('stops after max fix attempts', async () => {
    const provider = new ScriptedProvider([
      turn(call('write_adapted_file', { path: 'src/retry.ts', content: BROKEN }), call('run_verification')),
    ]);
    const { s } = await session(provider);
    const result = await s.run('integrate');
    expect(result.status).toBe('verification_failed');
    expect(result.fixAttempts).toBe(4);
    expect(provider.calls).toBe(4);
  });

  it('enforces max_iterations', async () => {
    const provider = new ScriptedProvider([
      turn(call('write_adapted_file', { path: 'src/retry.ts', content: GOOD })),
      turn(call('list_target_files', { dir: 'src' })),
    ]);
    const { s, root } = await session(provider, { agent: { maxIterations: 3, maxFixAttempts: 3, verifyTimeoutSec: 30 } });
    const result = await s.run('integrate');
    expect(result.status).toBe('max_iterations');
    expect(result.iterations).toBe(3);
    await expect(fs.access(path.join(root, 'src/retry.ts'))).rejects.toThrow();
  });

  it('blocks traversal, blind overwrites and leftover placeholders', async () => {
    const provider = new ScriptedProvider([
      turn(
        call('write_adapted_file', { path: '../evil.ts', content: 'x' }),
        call('write_adapted_file', { path: 'src/app/core/http/existing.ts', content: 'x' }),
        call('write_adapted_file', { path: 'src/new.ts', content: 'const n = {{MAX_RETRIES}};' }),
        call('write_adapted_file', { path: '.env', content: 'SECRET=1' }),
      ),
      turn(call('finish', { summary: 'nothing' })),
    ]);
    const { s } = await session(provider);
    const result = await s.run('integrate');
    const tools = provider.seen[1]!.filter((m) => m.role === 'tool').map((m) => m.content);
    expect(tools[0]).toMatch(/Blocked by path guard: Refusing path outside the project root/);
    expect(tools[1]).toMatch(/Read it with read_target_file first/);
    expect(tools[2]).toMatch(/unresolved placeholders \{\{MAX_RETRIES\}\}/);
    expect(tools[3]).toMatch(/Blocked by path guard/);
    expect(result.status).toBe('no_changes');
  });

  it('verifies on finish even if the model skipped run_verification', async () => {
    const provider = new ScriptedProvider([
      turn(call('write_adapted_file', { path: 'src/retry.ts', content: BROKEN })),
      turn(call('finish', { summary: 'done?' })),
      turn(call('write_adapted_file', { path: 'src/retry.ts', content: GOOD })),
      turn(call('finish', { summary: 'done' })),
    ]);
    const { s } = await session(provider);
    const result = await s.run('integrate');
    expect(result.status).toBe('applied');
    expect(result.fixAttempts).toBe(1);
    expect(result.summary).toBe('done');
  });

  it('pushes the model to write once when it reads a pattern and finishes without writing', async () => {
    const provider = new ScriptedProvider([
      turn(call('read_pattern', { id: 'angular-api-interceptor' })),
      turn(call('finish', { summary: 'added retry' })),
      turn(call('write_adapted_file', { path: 'src/retry.ts', content: GOOD })),
      turn(call('finish', { summary: 'added retry' })),
    ]);
    const { s, root } = await session(provider);
    const result = await s.run('integrate');
    expect(provider.seen[2]!.at(-1)!.content).toMatch(/have not written any file yet/);
    expect(result.status).toBe('applied');
    expect(await fs.readFile(path.join(root, 'src/retry.ts'), 'utf8')).toBe(GOOD);
  });

  it('pushes to write after a prose-only reply, and never reports a false summary', async () => {
    const provider = new ScriptedProvider([
      turn(call('read_pattern', { id: 'angular-api-interceptor' })),
      { content: 'Here is the adapted RetryHandler: ...', toolCalls: [] },
      turn(call('finish', { summary: 'Added RetryHandler' })),
    ]);
    const { s } = await session(provider);
    const result = await s.run('integrate');
    expect(provider.seen[2]!.at(-1)!.content).toMatch(/Call write_adapted_file now/);
    expect(result.status).toBe('no_changes');
    expect(result.summary).toBe('nothing was written (model said: Added RetryHandler)');
  });

  it('accepts JSON tool calls in plain text (models without native tools)', async () => {
    const provider = new ScriptedProvider([
      { content: '```json\n{"tool":"write_adapted_file","arguments":{"path":"src/retry.ts","content":"export const retry = 1;"}}\n```', toolCalls: [] },
      { content: '{"name":"finish","arguments":{"summary":"ok"}}', toolCalls: [] },
    ]);
    const { s, root } = await session(provider);
    const result = await s.run('integrate');
    expect(result.status).toBe('applied');
    expect(await fs.readFile(path.join(root, 'src/retry.ts'), 'utf8')).toBe(GOOD);
  });

  it('writes nothing when the user rejects the diff', async () => {
    const provider = new ScriptedProvider([
      turn(call('write_adapted_file', { path: 'src/retry.ts', content: GOOD }), call('run_verification')),
    ]);
    const { s, root } = await session(provider, { approve: async () => false });
    const result = await s.run('integrate');
    expect(result.status).toBe('rejected');
    await expect(fs.access(path.join(root, 'src/retry.ts'))).rejects.toThrow();
  });
});

describe('applyPattern', () => {
  it('deterministic mode renders the namespace from the destination folder', async () => {
    const root = await makeDotnetProject();
    const config = testConfig(await tempDir());
    const into = path.join(root, 'src/Demo.Application/Http');
    const result = await applyPattern(
      config,
      undefined,
      { pattern: 'retry http client', into, dryRun: false, vars: { MAX_RETRIES: '5' }, verifyCommand: 'node -e "0"', approve: async () => true },
      silent,
    );
    expect(result.status).toBe('applied');
    expect(result.patternId).toBe('dotnet-http-retry-handler');
    const code = await fs.readFile(path.join(into, 'RetryHandler.cs'), 'utf8');
    expect(code).toContain('namespace Demo.Uygulama.Http;');
    expect(code).toContain('public int MaxRetries { get; set; } = 5;');
    expect(code).not.toMatch(/\{\{/);
    expect(result.missingDependencies).toEqual([]);
  });

  it('dry run saves a plan that can be applied later without the LLM', async () => {
    const root = await makeNodeProject();
    const config = testConfig(await tempDir());
    const into = path.join(root, 'src/app/core/http');
    const dry = await applyPattern(config, undefined, { pattern: 'angular-api-interceptor', into, dryRun: true, approve: async () => true }, silent);
    expect(dry.status).toBe('dry-run');
    expect(dry.planId).toBeTruthy();
    expect(dry.diff).toContain("+const CORRELATION_HEADER = 'X-Correlation-ID';");
    await expect(fs.access(path.join(into, 'api.interceptor.ts'))).rejects.toThrow();

    const applied = await applyPattern(
      config,
      undefined,
      { pattern: '', into, dryRun: false, planId: dry.planId, verifyCommand: null, approve: async () => true },
      silent,
    );
    expect(applied.status).toBe('applied');
    expect(await fs.readFile(path.join(into, 'api-error.ts'), 'utf8')).toContain('class ApiError');
  });

  it('agent mode passes candidates and the destination to the model', async () => {
    const root = await makeDotnetProject();
    const provider = new ScriptedProvider([turn(call('finish', { summary: 'nothing to do' }))]);
    const result = await applyPattern(
      testConfig(await tempDir()),
      provider,
      { pattern: 'correlation logging', into: path.join(root, 'src/Demo.Api'), dryRun: true, approve: async () => true },
      silent,
    );
    const task = provider.seen[0]!.find((m) => m.role === 'user')!.content;
    expect(task).toContain('Destination folder (relative to root): src/Demo.Api');
    expect(task).toContain('dotnet-correlation-logging');
    expect(result.status).toBe('no_changes');
  });
});
