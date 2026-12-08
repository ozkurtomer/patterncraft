import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PatterncraftConfig } from '../src/config.js';
import type { ChatMessage, ChatOptions, ChatResponse, LLMProvider, ToolCall } from '../src/llm/types.js';
import { Logger } from '../src/logger.js';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const EXAMPLES = path.join(REPO_ROOT, 'examples', 'library');

export const silent = new Logger('silent');

export async function tempDir(prefix = 'pc-'): Promise<string> {
  return fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
}

export async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, 'utf8');
  }
}

/** A small .NET solution shaped like a Clean Architecture repo, with Turkish naming. */
export async function makeDotnetProject(): Promise<string> {
  const root = await tempDir('pc-dotnet-');
  await writeFiles(root, {
    '.git/HEAD': 'ref: refs/heads/main\n',
    'Demo.slnx': '<Solution />\n',
    'src/Demo.Api/Demo.Api.csproj':
      '<Project Sdk="Microsoft.NET.Sdk.Web">\n  <PropertyGroup>\n    <TargetFramework>net10.0</TargetFramework>\n    <Nullable>enable</Nullable>\n  </PropertyGroup>\n</Project>\n',
    'src/Demo.Api/Middleware/HataYonetimi.cs':
      'namespace Demo.Api.Middleware;\n\n/// <summary>Hataları yönetir.</summary>\npublic class HataYonetimi(RequestDelegate next, ILogger<HataYonetimi> log)\n{\n    public async Task InvokeAsync(HttpContext ctx)\n    {\n        try { await next(ctx); }\n        catch (BulunamadiHatasi ex) { log.LogWarning(ex, "Kayıt bulunamadı"); ctx.Response.StatusCode = 404; }\n    }\n}\n',
    'src/Demo.Application/Demo.Application.csproj':
      '<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <TargetFramework>net10.0</TargetFramework>\n    <RootNamespace>Demo.Uygulama</RootNamespace>\n  </PropertyGroup>\n  <ItemGroup>\n    <PackageReference Include="Microsoft.Extensions.Http" Version="10.0.0" />\n  </ItemGroup>\n</Project>\n',
    'src/Demo.Application/Exceptions/BulunamadiHatasi.cs':
      'namespace Demo.Uygulama.Exceptions;\n\npublic class BulunamadiHatasi(string mesaj) : Exception(mesaj);\n',
    'src/Demo.Application/Servisler/KullaniciServisi.cs':
      'namespace Demo.Uygulama.Servisler;\n\npublic class KullaniciServisi\n{\n    // Kullanıcı kaydını getirir; bulunamazsa hata fırlatır\n    public string Getir(int id) => id > 0 ? "kullanici" : throw new Exception("Kullanıcı bulunamadı");\n}\n',
  });
  return root;
}

export async function makeNodeProject(): Promise<string> {
  const root = await tempDir('pc-node-');
  await writeFiles(root, {
    'package.json': JSON.stringify({ name: 'web', type: 'module', dependencies: { '@angular/core': '^21.0.0', rxjs: '^7.8.0' }, devDependencies: { vitest: '^4.0.0' } }),
    'angular.json': '{}',
    'tsconfig.json': '{}',
    'tsconfig.app.json': '{}',
    'src/app/core/http/existing.ts': "import { inject } from '@angular/core';\n\nexport const value = 'x';\n",
  });
  return root;
}

export function testConfig(home: string, library = [EXAMPLES]): PatterncraftConfig {
  return {
    home,
    configPath: path.join(home, 'config.yaml'),
    indexPath: path.join(home, 'index.json'),
    library,
    llm: { provider: 'ollama', model: 'test', temperature: 0, maxTokens: 1000, timeoutSec: 5 },
    agent: { maxIterations: 8, maxFixAttempts: 3, verifyTimeoutSec: 30 },
  };
}

type Step = ChatResponse | ((messages: ChatMessage[]) => ChatResponse);

/** Deterministic fake LLM that replays scripted turns and records what it saw. */
export class ScriptedProvider implements LLMProvider {
  readonly name = 'scripted';
  readonly model = 'scripted-1';
  readonly seen: ChatMessage[][] = [];
  private turn = 0;

  constructor(private readonly steps: Step[]) {}

  async chat(messages: ChatMessage[], _options?: ChatOptions): Promise<ChatResponse> {
    this.seen.push(structuredClone(messages));
    const step = this.steps[Math.min(this.turn, this.steps.length - 1)]!;
    this.turn += 1;
    return typeof step === 'function' ? step(messages) : step;
  }

  get calls(): number {
    return this.turn;
  }
}

let n = 0;
export function call(name: string, args: Record<string, unknown> = {}): ToolCall {
  n += 1;
  return { id: `t${n}`, name, arguments: args };
}

export function turn(...calls: ToolCall[]): ChatResponse {
  return { content: '', toolCalls: calls };
}

export function lastToolResult(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === 'tool') return m.content;
  }
  return '';
}
