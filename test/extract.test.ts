import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { describe, expect, it } from 'vitest';
import { extractPattern, redactSecrets, savePattern } from '../src/agent/extract.js';
import { readIndex } from '../src/library/indexer.js';
import { ScriptedProvider, silent, tempDir, testConfig, writeFiles } from './helpers.js';

const SOURCE = `using Microsoft.Extensions.Logging;

namespace Nabiz.Infrastructure.Mail;

public class MailGonderici(ILogger<MailGonderici> log)
{
    private const string ApiKey = "sk-proj-abcdefghijklmnopqrstuvwxyz123456";
    private const string Endpoint = "https://mail.nabiz.example.com/v1/send";

    public void Gonder(string kime) => log.LogInformation("Mail gönderildi: {Kime} destek@nabiz.example.com", kime);
}
`;

describe('redactSecrets', () => {
  it('removes keys, tokens, passwords and connection-string secrets', () => {
    const { code, redactions } = redactSecrets(
      'const k = "sk-ant-api03-aaaaaaaaaaaaaaaaaaaaaaaaaaaa";\npassword: "hunter22"\nServer=db;User Id=sa;Password=P@ssw0rd!;\ntoken = \'ghp_abcdefghijklmnopqrstuvwxyz0123456789\'',
    );
    expect(redactions).toBeGreaterThanOrEqual(4);
    expect(code).not.toMatch(/sk-ant|hunter22|P@ssw0rd|ghp_/);
    expect(code).toContain('{{API_KEY}}');
    expect(code).toContain('Password={{DB_PASSWORD}}');
  });
});

describe('extractPattern', () => {
  it('heuristic mode generalises namespace, URLs, e-mails and secrets and saves to the library', async () => {
    const work = await tempDir();
    await writeFiles(work, { 'MailGonderici.cs': SOURCE });
    const lib = await tempDir();
    const config = testConfig(await tempDir(), [lib]);

    const result = await extractPattern(config, undefined, { file: path.join(work, 'MailGonderici.cs'), tags: ['mail'] }, silent);
    expect(result.mode).toBe('heuristic');
    expect(result.saved).toBe(true);
    expect(result.id).toBe('mail-gonderici');
    const content = result.files[0]!.content;
    expect(content).toContain('namespace {{NAMESPACE}};');
    expect(content).toContain('"{{BASE_URL}}"');
    expect(content).toContain('{{CONTACT_EMAIL}}');
    expect(content).toContain('{{API_KEY}}');
    expect(content).not.toContain('sk-proj');

    const meta = YAML.parse(await fs.readFile(path.join(lib, 'mail-gonderici', 'meta.yaml'), 'utf8'));
    expect(meta.language).toBe('csharp');
    expect(meta.placeholders.map((p: { name: string }) => p.name).sort()).toEqual(['API_KEY', 'BASE_URL', 'CONTACT_EMAIL']);
    expect((await readIndex(config.indexPath))!.entries.map((e) => e.id)).toEqual(['mail-gonderici']);

    await expect(extractPattern(config, undefined, { file: path.join(work, 'MailGonderici.cs') }, silent)).rejects.toThrow(/already exists/);
  });

  it('LLM mode repairs invalid JSON, never sends secrets and sanitises file names', async () => {
    const work = await tempDir();
    await writeFiles(work, { 'MailGonderici.cs': SOURCE });
    const good = {
      meta: {
        id: 'mail-sender',
        title: 'Mail sender',
        tags: ['mail'],
        language: 'csharp',
        placeholders: [{ name: 'MAIL_ENDPOINT', description: 'endpoint', default: 'https://example.com' }],
      },
      files: [{ name: '../../MailSender.cs', target: '../Mail/MailSender.cs', content: 'namespace {{NAMESPACE}};\n// {{MAIL_ENDPOINT}} {{FROM}}\n' }],
      readme: '# Mail sender',
    };
    const provider = new ScriptedProvider([
      { content: 'Sure! here is the pattern: {"meta": {"id": "x"}}', toolCalls: [] },
      { content: '```json\n' + JSON.stringify(good) + '\n```', toolCalls: [] },
    ]);
    const lib = await tempDir();
    const result = await extractPattern(testConfig(await tempDir(), [lib]), provider, { file: path.join(work, 'MailGonderici.cs'), lines: '3-10' }, silent);

    expect(provider.calls).toBe(2);
    const sent = provider.seen[0]!.map((m) => m.content).join('\n');
    expect(sent).not.toContain('sk-proj');
    expect(sent).not.toContain('using Microsoft.Extensions.Logging');
    expect(result.mode).toBe('llm');
    expect(result.meta.files[0]).toEqual({ source: 'files/MailSender.cs', target: 'Mail/MailSender.cs' });
    expect(result.meta.placeholders.map((p) => p.name)).toEqual(['MAIL_ENDPOINT', 'FROM']);
    await fs.access(path.join(lib, 'mail-sender', 'files', 'MailSender.cs'));
  });

  it('savePattern validates meta and writes a pattern supplied by an MCP client', async () => {
    const lib = await tempDir();
    const config = testConfig(await tempDir(), [lib]);
    const saved = await savePattern(config, {
      meta: { id: 'tiny', title: 'Tiny', language: 'typescript', tags: ['x'] },
      files: [{ name: 'tiny.ts', target: 'tiny.ts', content: 'export const t = 1;\n' }],
    });
    expect(saved.id).toBe('tiny');
    await expect(savePattern(config, { meta: { id: 'Bad Id', title: 't', language: 'ts' }, files: [{ name: 'a', target: 'a', content: 'a' }] })).rejects.toThrow();
  });
});
