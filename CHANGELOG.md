# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.2] - 2026-12-08

### Changed

- The npm package is `@ozkurtomer/patterncraft` (npm rejected the unscoped name). The commands stay `patterncraft` and `pcraft`.
- Releases are published to npm with trusted publishing (OIDC) and provenance; no npm token is stored in the repository.

## [0.1.1] - 2026-12-08

### Fixed

- Text tool calls from small local models are repaired before parsing (unescaped quotes and raw
  newlines inside code), so `write_adapted_file` from e.g. `qwen2.5-coder:7b` is no longer dropped.
- The agent loop asks the model once to write the files when it read a pattern but finished (or
  answered in prose) without writing anything; a `no_changes` run no longer echoes a "files added" summary.
- Node.js requirement raised to 22.12+ (required by commander 15 and vitest 5); CI tests Node 22 and 24.

### Added

- Demo GIF in the README.
- npm package: `npm install -g @ozkurtomer/patterncraft` or `npx @ozkurtomer/patterncraft`; publish workflow with npm provenance.
- Claude Code plugin marketplace (`/plugin marketplace add ozkurtomer/patterncraft`); `.mcp.json` runs the server through `npx`.

## [0.1.0] - 2026-12-08

### Added

- Pattern library format (`meta.yaml` + `README.md` + `files/`) with zod validation.
- Indexer (`index.json`) and offline BM25 search with synonyms and Turkish character folding.
- Project inspector: stack detection (.NET, Angular, Ionic/Capacitor, Expo, Node, Go, Rust, Swift), style profile,
  namespace derivation from `.csproj`, naming-language detection, similar files, verification command.
- Adaptive integration loop with tools `inspect_target`, `list_target_files`, `read_target_file`, `search_patterns`,
  `read_pattern`, `write_adapted_file`, `run_verification`, `finish`; `max_iterations` and 3 self-healing attempts.
- Safety layer: path-traversal and symlink guard, staged change sets, diffs, backups, plans and rollback.
- LLM providers: Ollama, OpenAI-compatible, Anthropic, with a JSON tool-call fallback.
- Pattern extractor with local secret redaction, LLM and heuristic modes.
- CLI: `init`, `index`, `search`, `show`, `inspect`, `add`, `extract`, `rollback`, `doctor`, `mcp`.
- MCP server with 10 tools and a Claude Code skill.
- Example patterns: .NET retry handler, Result + ProblemDetails, correlation id logging, Angular API interceptor.
