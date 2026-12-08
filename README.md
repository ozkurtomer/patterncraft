<div align="center">

# patterncraft

**Your own code patterns, adapted to any project, verified by the build.**

[![npm](https://img.shields.io/npm/v/@ozkurtomer/patterncraft?color=cb3837&logo=npm)](https://www.npmjs.com/package/@ozkurtomer/patterncraft)
[![CI](https://github.com/ozkurtomer/patterncraft/actions/workflows/ci.yml/badge.svg)](https://github.com/ozkurtomer/patterncraft/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node](https://img.shields.io/badge/node-%E2%89%A522.12-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-server-8A2BE2)
![Ollama](https://img.shields.io/badge/Ollama-local%20LLM-000000)

[Quick start](#install) · [CLI](#cli) · [Claude Code](#claude-code-mcp--skill) · [Writing patterns](#writing-patterns) · [Architecture](#architecture) · [Türkçe](README.tr.md)

</div>

<p align="center">
  <img src="docs/demo.gif" alt="patterncraft demo" width="800">
</p>

patterncraft indexes the helpers, middlewares, API clients and architecture templates you already
wrote, adapts them to the conventions of the project you are working on (namespace, logging, error
types, naming language, formatting), writes them with backups and keeps fixing until the build passes.
It can also turn good code from a project into a new reusable pattern.

```bash
npx @ozkurtomer/patterncraft init --with-examples && npx @ozkurtomer/patterncraft search retry
```

It runs as a **CLI** and as an **MCP server** with a ready-made **Claude Code skill**, and works with
**local models through Ollama** (`qwen2.5-coder`) or any **OpenAI- or Anthropic-compatible API**.

An example session:

```text
$ patterncraft add "retry http client" --into src/Nabiz.Infrastructure/Http
project root: ~/Projects/Nabiz
[step 1/8] inspect_target retry, httpclient
[step 2/8] read_target_file src/Nabiz.Infrastructure/DependencyInjection.cs
[step 3/8] read_pattern dotnet-http-retry-handler
[step 4/8] write_adapted_file src/Nabiz.Infrastructure/Http/TekrarDenemeHandler.cs
  new src/Nabiz.Infrastructure/Http/TekrarDenemeHandler.cs (+96 -0) – Turkish naming, Nabiz.Infrastructure.Http namespace
[step 5/8] run_verification
  $ dotnet build "src/Nabiz.Infrastructure/Nabiz.Infrastructure.csproj" -nologo -v q
! verification failed (exit 1); fix attempt 1/3
[step 6/8] write_adapted_file src/Nabiz.Infrastructure/Http/TekrarDenemeHandler.cs
[step 7/8] run_verification
✔ verification passed in 6.2s
[step 8/8] finish
status: applied  (mode agent, 8 iterations, 1 fix attempts)
```

## Why

Good code gets forgotten in old repositories. Copy-pasting it into a new project breaks on
namespaces, imports, logger types, error conventions and naming. patterncraft keeps those patterns
in one searchable library and lets an agent do the boring adaptation, with guardrails:

- writes are **staged and diffed** first, then written with **backups** and **one-command rollback**
- the agent **cannot leave the project root** (path-traversal and symlink guard, `.git`/`node_modules`/`bin`/`obj`/`.env` are off limits)
- the **verification command is detected, not chosen by the model** (`dotnet build`, `tsc --noEmit`, `npm run typecheck`, `go build`, …)
- **max_iterations** and **max 3 self-healing fix attempts**, every step logged
- **secrets are redacted locally** before any code is sent to a model during extraction

### How it compares

| | Copy-paste from an old repo | Generic AI completion | **patterncraft** |
| --- | :---: | :---: | :---: |
| Uses *your* proven code | ✅ | ❌ | ✅ |
| Adapts namespace, logger, error types, naming | ❌ | partly | ✅ |
| Checks the result with your build | ❌ | ❌ | ✅ (self-healing, max 3 fixes) |
| Diff preview, backups, rollback | ❌ | ❌ | ✅ |
| Works offline with a local model | ✅ | rarely | ✅ (Ollama) or no LLM at all |
| Grows your library from new code | ❌ | ❌ | ✅ (`extract`) |

## Install

Requires Node.js 22.12+.

```bash
npm install -g @ozkurtomer/patterncraft     # puts `patterncraft` and `pcraft` on your PATH
patterncraft init --with-examples
patterncraft search retry
```

Or run it without installing: `npx @ozkurtomer/patterncraft <command>`.

`init` creates `~/.patterncraft/` with `config.yaml`, `library/` and `index.json`.

<details>
<summary>From source</summary>

```bash
git clone https://github.com/ozkurtomer/patterncraft.git
cd patterncraft
npm install          # also builds dist/
npm link
```

</details>

## Configure the model

`~/.patterncraft/config.yaml` (environment variables and CLI flags override it):

```yaml
library:
  - ~/.patterncraft/library
  - ~/Projects/shared-patterns        # any number of folders

llm:
  provider: ollama                    # ollama | openai | anthropic
  model: qwen2.5-coder:14b
  temperature: 0.1

agent:
  maxIterations: 8                    # hard cap on LLM turns
  maxFixAttempts: 3                   # self-healing attempts after a failed build
  verifyTimeoutSec: 180
```

### Ollama (local, free, private)

```bash
ollama pull qwen2.5-coder:14b         # 7b works on 16 GB machines, 32b is best
patterncraft doctor                   # checks config, library and that the model answers
```

`OLLAMA_HOST` is respected. Models with native tool calling work best (qwen2.5-coder, llama3.1+,
mistral-nemo); models without it can answer with `{"tool": "...", "arguments": {...}}` JSON, which is
parsed as a fallback.

### OpenAI-compatible (OpenAI, OpenRouter, Groq, LM Studio, vLLM, llama.cpp…)

```yaml
llm:
  provider: openai
  model: gpt-4.1
  baseUrl: https://api.openai.com/v1  # or http://localhost:1234/v1 for LM Studio
  apiKeyEnv: OPENAI_API_KEY           # name of the env var, never the key itself
```

### Anthropic

```yaml
llm:
  provider: anthropic
  model: claude-sonnet-5-5
  apiKeyEnv: ANTHROPIC_API_KEY
```

One-off overrides: `--provider openai --model gpt-4.1 --base-url …`, or
`PATTERNCRAFT_PROVIDER`, `PATTERNCRAFT_MODEL`, `PATTERNCRAFT_BASE_URL`, `PATTERNCRAFT_LIBRARY`.

## CLI

| Command | What it does |
| --- | --- |
| `patterncraft init [--with-examples] [--claude [dir]]` | create `~/.patterncraft`; copy examples; install the Claude Code skill + `.mcp.json` into a project |
| `patterncraft index` | rescan library folders, rebuild `index.json`, report invalid patterns |
| `patterncraft search <words…> [-l csharp] [-f angular] [-t tag]` | BM25 search over id, title, tags, docs (Turkish-aware) |
| `patterncraft show <id>` | print metadata, docs and templates |
| `patterncraft inspect [dir] [-k words…]` | print the project profile the agent sees |
| `patterncraft add <pattern> --into <dir>` | adapt + write + verify + self-heal |
| `patterncraft extract <file> [--lines 10-80]` | generalise code into a new pattern |
| `patterncraft rollback [backupId] [--root dir] [--list]` | undo a write |
| `patterncraft doctor` | check config, library and LLM connectivity |
| `patterncraft mcp` | start the MCP server on stdio |

### `add`

```bash
# Preview: stage files, print the diff, save a plan. Nothing is written.
patterncraft add "retry client" --into ./src/Nabiz.Infrastructure/Http --dry-run

# Apply exactly that plan later (no second LLM call), then verify and self-heal if needed.
patterncraft add --plan 3f9c1a2b7d4e --into ./src/Nabiz.Infrastructure/Http

# Interactive: shows the diff and asks [y]es / [n]o / [a]lways before writing.
patterncraft add dotnet-correlation-logging --into ./src/Nabiz.Api/Middleware \
  --instructions "SERVICE_NAME should be Nabiz.Api, use Turkish log messages"

# Without any LLM: placeholder values + namespace derived from the folder.
patterncraft add angular-api-interceptor --into ./web/src/app/core/http --no-llm \
  --set API_URL_PREFIX=/api --set NETWORK_ERROR_MESSAGE="Sunucuya ulaşılamadı."
```

Options: `--root`, `--yes`, `--set NAME=value`, `--verify "<cmd>"`, `--no-verify`,
`--max-iterations n`, `--json`, `--provider/--model/--base-url`, `--no-llm`.

A project can pin its verification command in `.patterncraft.yaml`:

```yaml
verify: dotnet build Nabiz.slnx -nologo -v q && dotnet test api/Nabiz.Tests --no-build
```

### `extract`

```bash
patterncraft extract ./src/Nabiz.Api/Middleware/HataYonetimi.cs --id dotnet-error-middleware --tag hata
patterncraft extract ./web/src/app/core/auth.guard.ts --lines 1-60 --dry-run
```

The extractor removes business rules and hardcoded values, introduces `{{PLACEHOLDERS}}` with
defaults, writes `meta.yaml`, `README.md` and `files/`, then re-indexes. Invalid model output is
repaired automatically (up to 3 tries). With `--no-llm` a heuristic version replaces the C#
namespace, URLs, e-mail addresses and secrets.

## Claude Code (MCP + skill)

As a plugin (skill + MCP server in one step):

```text
/plugin marketplace add ozkurtomer/patterncraft
/plugin install patterncraft@patterncraft
```

Per project:

```bash
cd ~/Projects/Nabiz
patterncraft init --claude          # adds .claude/skills/patterncraft/SKILL.md and .mcp.json
```

or register only the MCP server globally:

```bash
claude mcp add patterncraft -- npx -y @ozkurtomer/patterncraft mcp
```

Then just ask Claude Code:

- "Kütüphanemdeki retry kalıbını Infrastructure katmanına ekle."
- "Add my correlation id logging pattern to the API and wire it in Program.cs."
- "Bu HataYonetimi middleware'ini kalıp olarak kaydet."

MCP tools:

| Tool | Purpose |
| --- | --- |
| `search_patterns` | search the library |
| `inspect_pattern` | templates, placeholders, notes |
| `inspect_target` | project profile: stacks, style, namespace, similar files, verify command |
| `apply_pattern` | delegated apply: `mode: template` or `agent`, `dry_run` → `plan_id` → apply |
| `write_file` | guarded write with backup and diff (for client-driven adaptation) |
| `run_verification` | run the detected build/typecheck command |
| `extract_pattern` | file → pattern (LLM or heuristic) |
| `save_pattern` | save a pattern the client generalised itself |
| `reindex_library` | rebuild the index |
| `rollback` | undo a write |

Inside Claude Code the skill makes Claude do the adaptation itself (it is the stronger model) and use
patterncraft for search, project analysis, guarded writes and verification. `apply_pattern` with
`mode: "agent"` delegates to your local model instead.

Other MCP clients (Claude Desktop, Cursor, Windsurf…) use the same entry:

```json
{ "mcpServers": { "patterncraft": { "command": "npx", "args": ["-y", "@ozkurtomer/patterncraft", "mcp"] } } }
```

### Glama

patterncraft is listed in the [Glama MCP server directory](https://glama.ai/mcp/servers/ozkurtomer/patterncraft),
where you can browse its tools, check its quality score and try it online with the
[MCP Inspector](https://glama.ai/mcp/inspector).

[![patterncraft MCP server](https://glama.ai/mcp/servers/ozkurtomer/patterncraft/badges/card.svg)](https://glama.ai/mcp/servers/ozkurtomer/patterncraft)

## Writing patterns

```text
~/.patterncraft/library/
└── dotnet-http-retry-handler/
    ├── meta.yaml
    ├── README.md            # intent, usage, how to adapt (fed to the agent)
    └── files/
        └── RetryHandler.cs  # template with {{PLACEHOLDERS}}
```

```yaml
id: dotnet-http-retry-handler          # kebab-case, unique
title: Exponential Backoff Retry Handler for HttpClient
version: 1.0.0
description: …
tags: [retry, backoff, httpclient]
language: csharp
framework: aspnetcore
dependencies: [nuget:Microsoft.Extensions.Http]   # reported if missing, never auto-installed
when_to_use: [ … ]
when_not_to_use: [ … ]
files:
  - source: files/RetryHandler.cs
    target: RetryHandler.cs                         # relative to --into, may use placeholders
placeholders:
  - name: MAX_RETRIES
    description: Default number of retries
    default: "3"
adaptation_notes:
  - Register with services.AddHttpClient<T>().AddRetryHandler()
```

`{{NAMESPACE}}`, `{{ROOT_NAMESPACE}}` and `{{PROJECT_NAME}}` are filled automatically from the
destination (`RootNamespace` of the nearest `.csproj` + folder path).

### Bundled examples

| id | stack | what |
| --- | --- | --- |
| `dotnet-http-retry-handler` | ASP.NET Core | `DelegatingHandler` with exponential backoff, full jitter, `Retry-After`, idempotency check |
| `dotnet-result-problemdetails` | ASP.NET Core | `Result<T>` + typed errors + exception hierarchy + `IExceptionHandler` → RFC 9457 ProblemDetails |
| `dotnet-correlation-logging` | ASP.NET Core | correlation id middleware, log scopes, HttpClient propagation, JSON console logging |
| `angular-api-interceptor` | Angular | functional interceptor: correlation header, retry with backoff, ProblemDetails → `ApiError` |

## Architecture

```mermaid
flowchart LR
    T[Terminal] --> CLI
    C[Claude Code / Desktop / Cursor] -->|stdio| MCP[MCP server]
    CLI --> CORE
    MCP --> CORE
    subgraph CORE[core]
        LIB[library<br/>schema · scanner · index.json · BM25]
        PRJ[project<br/>inspect · verify]
        AG[agent<br/>apply · loop · tools · extract]
        SAFE[safety<br/>PathGuard · ChangeSet · rollback]
        LLM[llm<br/>Ollama · OpenAI-compat · Anthropic]
    end
    AG --> LIB
    AG --> PRJ
    AG --> SAFE
    AG --> LLM
    SAFE -->|staged writes + backups| FS[(target project)]
    PRJ -->|dotnet build / tsc| FS
```

```mermaid
sequenceDiagram
    autonumber
    participant U as You
    participant A as Agent loop
    participant M as LLM
    participant P as Project
    U->>A: add "retry client" --into src/Infra/Http
    A->>M: task + top-3 candidates
    M->>A: inspect_target, read_target_file, read_pattern
    A->>P: analyse stack, style, namespace
    M->>A: write_adapted_file (staged, diffed)
    A->>U: diff → approve?
    U->>A: yes
    A->>P: backup + write, run verification
    P-->>A: build errors
    A->>M: errors (fix attempt 1/3)
    M->>A: write_adapted_file (fix)
    A->>P: backup + write, run verification
    P-->>A: ok
    M->>A: finish(summary, follow-ups)
```

**Adaptive integration loop** (`src/agent/session.ts`):

1. **Discover** – `inspect_target`, `list_target_files`, `read_target_file`
2. **Match** – `search_patterns`, `read_pattern` (top candidates are pre-ranked by BM25)
3. **Adapt & write** – `write_adapted_file` stages full files in an in-memory overlay; rejects paths
   outside the root, unresolved placeholders and overwriting files the agent has not read
4. **Verify** – `run_verification` asks for approval (diff), commits with backups, runs the detected
   command; failures are fed back with a fix budget (default 3). If the model calls `finish` with
   unverified changes, the harness verifies anyway.
5. **Finish** – summary + follow-ups (missing packages, registration lines)

Hard limits: `maxIterations` LLM turns, `maxFixAttempts`, 12 files per run, verification timeout.

### Directory tree

```text
patterncraft/
├── src/
│   ├── cli.ts                 # commander CLI: init, index, search, show, inspect, add, extract, rollback, doctor, mcp
│   ├── index.ts               # programmatic API
│   ├── config.ts              # layered config (defaults < config.yaml < env < flags)
│   ├── logger.ts              # step logger on stderr, colored diffs
│   ├── library/
│   │   ├── schema.ts          # meta.yaml zod schema
│   │   ├── scanner.ts         # find + validate pattern folders
│   │   ├── indexer.ts         # index.json build/load
│   │   ├── search.ts          # BM25 + synonyms + Turkish folding
│   │   └── template.ts        # {{PLACEHOLDER}} rendering
│   ├── project/
│   │   ├── inspect.ts         # root detection, stacks, style, namespace, similar files, verify command
│   │   └── verify.ts          # run verification with timeout + output capture
│   ├── agent/
│   │   ├── prompts.ts         # system prompts
│   │   ├── tools.ts           # tool JSON schemas
│   │   ├── session.ts         # ReAct loop, guardrails, self-healing
│   │   ├── apply.ts           # agent / template / plan modes
│   │   └── extract.ts         # pattern extractor + secret redaction + save
│   ├── safety/
│   │   ├── paths.ts           # path traversal + symlink guard
│   │   └── changeset.ts       # staging overlay, diff, backups, plans, rollback
│   ├── llm/
│   │   ├── types.ts           # provider interface + text tool-call fallback
│   │   ├── ollama.ts · openai.ts · anthropic.ts · factory.ts
│   └── mcp/server.ts          # MCP tools
├── examples/library/          # 4 ready-to-use patterns
├── skills/patterncraft/SKILL.md     # skill source (installed by `init --claude`)
├── .claude/skills/patterncraft/SKILL.md  # same skill, active for this repo
├── scripts/check-dotnet-examples.sh   # renders + builds the .NET examples
├── docs/demo.tape             # VHS script for the demo GIF
├── test/                      # vitest: guard, changeset, index/search, inspect, agent loop, extractor, providers, MCP
├── .github/                   # CI, issue/PR templates, dependabot
└── CONTRIBUTING.md · SECURITY.md · CODE_OF_CONDUCT.md · CHANGELOG.md
```

## Development

```bash
npm install
npm test             # vitest (agent loop is tested with a scripted fake LLM)
npm run typecheck
npm run build
npm run check:examples                  # renders + builds the .NET examples (needs the .NET 10 SDK)
vhs docs/demo.tape                      # re-record docs/demo.gif
```

## Roadmap

- [ ] Embedding search (optional, local) next to BM25
- [ ] Multi-file patterns that span layers (Application + Infrastructure + Api in one go)
- [ ] `patterncraft diff <id>`: compare a pattern with the copies already living in your projects
- [ ] Pattern versions and "upgrade the copies in my projects" flow
- [ ] More example patterns: EF Core outbox, xUnit WebApplicationFactory setup, Expo/Supabase auth hook

Ideas and pattern proposals are welcome in [issues](https://github.com/ozkurtomer/patterncraft/issues).
If patterncraft saves you time, a ⭐ helps others find it.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © ozkurtomer
