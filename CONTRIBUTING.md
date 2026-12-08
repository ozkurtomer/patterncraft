# Contributing to patterncraft

Thanks for helping! Bug reports, new example patterns, stack detectors and provider fixes are all welcome.

## Setup

```bash
git clone https://github.com/ozkurtomer/patterncraft.git
cd patterncraft
nvm use            # Node 22 (see .nvmrc); Node 22.12+ required
npm install
npm test
npm run typecheck
```

Run the CLI from source after `npm run build` with `node dist/cli.js …`, or `npm link` to get `patterncraft` on your PATH.
Use a throwaway home so you do not touch your real library:

```bash
export PATTERNCRAFT_HOME=$(mktemp -d)
node dist/cli.js init --with-examples
```

## Project layout

| Folder | Responsibility |
| --- | --- |
| `src/library` | pattern schema, scanner, index, search, templates |
| `src/project` | target project inspection and verification |
| `src/agent` | integration loop, tools, prompts, apply modes, extractor |
| `src/safety` | path guard, change sets, backups, rollback |
| `src/llm` | provider interface and implementations |
| `src/mcp` | MCP server |
| `examples/library` | bundled patterns |
| `skills/patterncraft` | Claude Code skill source |

## Guidelines

- **Tests first for behaviour changes.** The agent loop is tested with `ScriptedProvider` (`test/helpers.ts`), a fake
  LLM that replays tool calls, so no model or network is needed.
- **Guardrails live in code, not in prompts.** Anything the model must not do (write outside the root, pick the
  verification command, skip verification) has to be enforced in `src/agent/session.ts` or `src/safety/`.
- **No new runtime dependencies** unless they replace a lot of code. HTTP uses the built-in `fetch`.
- stdout belongs to command output and the MCP protocol; log to stderr through `src/logger.ts`.
- Keep `README.md` and `README.tr.md` in sync for user-facing changes and add a line to `CHANGELOG.md`.

## Adding an example pattern

1. Create `examples/library/<id>/meta.yaml`, `README.md` and `files/…` (see [Writing patterns](README.md#writing-patterns)).
2. Every `{{PLACEHOLDER}}` used in templates must be declared in `placeholders` with a default
   (`test/library.test.ts` enforces this).
3. Templates must compile once rendered with their defaults. For .NET patterns extend
   `scripts/check-dotnet-examples.sh`; for TypeScript patterns compile them with `tsc --strict`.
4. Add a search expectation to `test/library.test.ts` if the pattern should win a common query.

## Adding a stack

Stack detection is in `src/project/inspect.ts`: manifest names, `NODE_FRAMEWORKS`, `detectVerifyCommand` and
`detectStyle`. Add a fixture project to `test/helpers.ts` and assertions to `test/inspect.test.ts`.

## Pull requests

- One topic per PR, with a short description of the why.
- `npm test` and `npm run typecheck` must pass; CI also builds the .NET examples.
- By contributing you agree that your work is released under the MIT license.
