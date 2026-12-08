# Security Policy

patterncraft writes files into your projects and runs your build command, so safety bugs matter.

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.x | yes |

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private vulnerability reporting
(**Security → Report a vulnerability** on the repository page). You will get an answer within 7 days.

Especially interesting:

- writing or reading outside the project root (path traversal, symlinks, Windows paths)
- ways for model output to choose or alter the command that `run_verification` executes
- secrets surviving `extract` / `save_pattern` redaction
- MCP tools doing more than their description says

## Built-in protections

- `PathGuard` resolves every path against the project root, follows symlinks of the deepest existing ancestor and
  refuses `.git`, `node_modules`, `bin`, `obj`, `.patterncraft` and `.env*`.
- Writes are staged, shown as a diff, approved, backed up and reversible with `patterncraft rollback`.
- The verification command comes from detection or `.patterncraft.yaml`, never from the model.
- API keys are read from environment variables; the config only stores the variable name.
- Extraction redacts keys, tokens, JWTs, private keys and passwords before anything reaches a model.
