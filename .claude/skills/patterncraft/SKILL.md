---
name: patterncraft
description: Reuse the user's own code patterns (retry handlers, error handling, logging middleware, interceptors, test setups) instead of writing them from scratch, adapt them to the current project's conventions and verify the build; also save good code from this project back into the pattern library. Use when the user asks to add a common building block, mentions "my pattern/snippet/kalıp/şablon", or asks to extract/save code as a reusable pattern.
---

# patterncraft

patterncraft is the user's personal pattern library, exposed through the `patterncraft` MCP server
(tools below) and the `patterncraft` CLI. Patterns are folders with `meta.yaml`, `README.md` and
template files containing `{{PLACEHOLDER}}` markers.

## When to use

- The user asks for a cross-cutting building block: retry/backoff, HTTP client, error handling,
  Result type, ProblemDetails, logging, correlation id, middleware, interceptor, auth helper, test fixture.
- The user says "use my pattern", "kütüphanemdeki kalıbı ekle", "snippet", "şablon".
- The user wants to keep a piece of code for later: "extract this", "bunu kalıp olarak kaydet".

Do **not** use it for one-off business logic, or when the project already has an equivalent
implementation (check with `inspect_target` → `similarFiles` first and say so).

## Workflow: add a pattern (client-driven, preferred inside Claude Code)

1. `search_patterns` with the user's words (Turkish or English both work). Pick the best hit; read
   its `when_not_to_use` and tell the user if it does not fit.
2. `inspect_pattern` to get templates, placeholders and adaptation notes.
3. `inspect_target` with `root` = project root, `focus_dir` = destination folder and `keywords` = the
   pattern tags. Note: `suggestedNamespace`, `style` (indent, file-scoped namespaces, primary
   constructors, `identifierLanguage`, logging, error handling), `similarFiles`, `verifyCommand`.
4. Read 1–2 of the `similarFiles` with your own Read tool to copy real conventions.
5. Adapt every template yourself:
   - fill all `{{PLACEHOLDERS}}`; use `suggestedNamespace` for C#
   - reuse existing exception/result/logger types instead of adding parallel ones
   - if `identifierLanguage` is `tr`, name new types, methods and messages in Turkish
     (e.g. `TekrarDenemeHandler`, "Beklenmeyen bir hata oluştu.")
   - in Clean Architecture repos put abstractions in `*.Application`, HTTP/infra code in
     `*.Infrastructure`, middleware in `*.Api`
6. Write each file with `write_file` (`dry_run: true` first if the user wants to review). It refuses
   paths outside the root and keeps a backup.
7. Apply registration lines (e.g. in `Program.cs`) with minimal edits.
8. `run_verification` (`root`, `focus_dir`). On failure, fix only what you wrote and re-run.
   **Stop after 3 failed fix attempts**, show the errors and offer `rollback`.
9. Summarise: files written, adaptations, missing dependencies from the pattern's `dependencies`.

## Workflow: delegated apply

If the user wants patterncraft's own agent (local Ollama model) to do it:
`apply_pattern` with `mode: "agent"` and `dry_run: true` → show the diff → `apply_pattern` with the
returned `plan_id` → it writes with backups, verifies and self-heals (max 3 fixes).
`mode: "template"` renders placeholders and namespace without any LLM.

## Workflow: extract a pattern

- Generalise it yourself and call `save_pattern` with `meta` (`id` kebab-case, `title`, `description`,
  `tags`, `language`, `framework`, `dependencies`, `when_to_use`, `when_not_to_use`, `placeholders`
  with defaults, `adaptation_notes`), `files` (`name`, `target`, `content`) and a short `readme`.
  Remove business rules, hardcoded URLs, tenant ids and secrets; use `{{NAMESPACE}}` for C# namespaces.
- Or call `extract_pattern` (`use_llm: true` for the configured model, otherwise heuristic).
- Then `reindex_library` is done automatically; confirm with `search_patterns`.

## Safety rules

- Never write outside the project root; never touch `.git`, `node_modules`, `bin`, `obj`, `.env*`.
- Never put secrets into a pattern; secret-looking values are redacted but double-check.
- `rollback` undoes the latest patterncraft write in a project (`backup_id` for older ones).

## CLI equivalents

```bash
patterncraft search "retry client"
patterncraft add "retry client" --into ./src/Nabiz.Infrastructure/Http --dry-run
patterncraft add --plan <id> --into ./src/Nabiz.Infrastructure/Http
patterncraft extract ./src/Nabiz.Api/Middleware/HataYonetimi.cs --id dotnet-error-middleware
patterncraft rollback --root .
```
