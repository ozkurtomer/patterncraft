import type { ToolSpec } from '../llm/types.js';

/** JSON-schema tool definitions exposed to the LLM inside the integration loop. */
export const AGENT_TOOLS: ToolSpec[] = [
  {
    name: 'inspect_target',
    description:
      'Analyse the target project: stacks, manifests, folder tree, style conventions, suggested namespace for the destination folder, similar files, verification command.',
    parameters: {
      type: 'object',
      properties: {
        keywords: { type: 'array', items: { type: 'string' }, description: 'Words used to find similar existing files.' },
      },
    },
  },
  {
    name: 'list_target_files',
    description: 'List files in the target project, optionally under a sub-folder and/or containing a substring.',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Folder relative to the project root.' },
        contains: { type: 'string', description: 'Only paths containing this substring.' },
      },
    },
  },
  {
    name: 'read_target_file',
    description: 'Read a file from the target project (staged changes included). Use line ranges for big files.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path relative to the project root.' },
        start_line: { type: 'integer', minimum: 1 },
        end_line: { type: 'integer', minimum: 1 },
      },
      required: ['path'],
    },
  },
  {
    name: 'search_patterns',
    description: 'Search the personal pattern library.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string' }, language: { type: 'string' } },
      required: ['query'],
    },
  },
  {
    name: 'read_pattern',
    description: 'Read a pattern: metadata, documentation, placeholders and every template file.',
    parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'write_adapted_file',
    description:
      'Stage the COMPLETE adapted content of one file (relative to the project root). Returns a diff. Existing files must be read first.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        content: { type: 'string' },
        reason: { type: 'string', description: 'One line: what was adapted.' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'run_verification',
    description: "Write staged files to disk (with backups) and run the project's build/typecheck command. Returns errors.",
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'finish',
    description: 'End the task with a short summary of what was done and any manual follow-ups.',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        follow_ups: { type: 'array', items: { type: 'string' } },
      },
      required: ['summary'],
    },
  },
];

export const AGENT_TOOL_NAMES = AGENT_TOOLS.map((t) => t.name);
