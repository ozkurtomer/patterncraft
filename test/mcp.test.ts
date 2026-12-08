import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { createMcpServer } from '../src/mcp/server.js';
import { makeDotnetProject, tempDir, testConfig } from './helpers.js';

async function connect() {
  const server = createMcpServer(testConfig(await tempDir()), 'test');
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

function text(result: unknown): string {
  return (result as { content: Array<{ text: string }> }).content[0]!.text;
}

describe('MCP server', () => {
  it('lists the tools', async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'apply_pattern',
      'extract_pattern',
      'inspect_pattern',
      'inspect_target',
      'reindex_library',
      'rollback',
      'run_verification',
      'save_pattern',
      'search_patterns',
      'write_file',
    ]);
  });

  it('search → inspect → apply (dry run) → apply plan → rollback', async () => {
    const client = await connect();
    const root = await makeDotnetProject();

    const hits = JSON.parse(text(await client.callTool({ name: 'search_patterns', arguments: { query: 'problem details error handling' } })));
    expect(hits[0].id).toBe('dotnet-result-problemdetails');

    const doc = text(await client.callTool({ name: 'inspect_pattern', arguments: { id: hits[0].id } }));
    expect(doc).toContain('GlobalExceptionHandler');

    const dry = JSON.parse(
      text(await client.callTool({ name: 'apply_pattern', arguments: { pattern: hits[0].id, root, into: 'src/Demo.Api/Errors' } })),
    );
    expect(dry.status).toBe('dry-run');
    expect(dry.files).toHaveLength(3);
    expect(dry.diff).toContain('+namespace Demo.Api.Errors;');

    const applied = JSON.parse(
      text(await client.callTool({ name: 'apply_pattern', arguments: { pattern: hits[0].id, root, into: 'src/Demo.Api/Errors', plan_id: dry.planId, skip_verify: true } })),
    );
    expect(applied.status).toBe('applied');
    await fs.access(path.join(root, 'src/Demo.Api/Errors/Result.cs'));

    await client.callTool({ name: 'rollback', arguments: { root } });
    await expect(fs.access(path.join(root, 'src/Demo.Api/Errors/Result.cs'))).rejects.toThrow();
  });

  it('write_file is guarded and backed up', async () => {
    const client = await connect();
    const root = await makeDotnetProject();
    const blocked = await client.callTool({ name: 'write_file', arguments: { root, path: '../outside.txt', content: 'x' } });
    expect(blocked.isError).toBe(true);
    expect(text(blocked)).toMatch(/outside the project root/);

    const ok = JSON.parse(text(await client.callTool({ name: 'write_file', arguments: { root, path: 'src/Demo.Api/Yeni.cs', content: 'namespace Demo.Api;\n' } })));
    expect(ok.created).toBe(true);
    expect(ok.backup).toBeTruthy();

    const profile = JSON.parse(text(await client.callTool({ name: 'inspect_target', arguments: { root, focus_dir: 'src/Demo.Api' } })));
    expect(profile.suggestedNamespace).toBe('Demo.Api');
  });
});
