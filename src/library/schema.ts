import { z } from 'zod';

/**
 * meta.yaml schema. One pattern = one folder:
 *
 *   <library>/<pattern-id>/
 *     meta.yaml        ← this schema
 *     README.md        ← human docs: intent, usage, adaptation notes (optional)
 *     files/...        ← template files; may contain {{PLACEHOLDER}} markers
 */

export const PatternFileSchema = z.object({
  /** Path of the template file, relative to the pattern folder. */
  source: z.string().min(1),
  /**
   * Suggested destination relative to the `--into` directory. May contain
   * placeholders, e.g. "{{FEATURE_DIR}}/RetryHandler.cs".
   */
  target: z.string().min(1),
  description: z.string().optional(),
});

export const PlaceholderSchema = z.object({
  name: z.string().regex(/^[A-Z][A-Z0-9_]*$/, 'placeholder names are UPPER_SNAKE_CASE'),
  description: z.string().default(''),
  default: z.string().optional(),
});

export const PatternMetaSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'id must be kebab-case'),
  title: z.string().min(1),
  version: z.string().default('1.0.0'),
  description: z.string().default(''),
  tags: z.array(z.string()).default([]),
  language: z.string().min(1),
  framework: z.string().optional(),
  /** Packages the pattern needs (NuGet, npm, pip...). Reported, never auto-installed. */
  dependencies: z.array(z.string()).default([]),
  when_to_use: z.array(z.string()).default([]),
  when_not_to_use: z.array(z.string()).default([]),
  files: z.array(PatternFileSchema).min(1),
  placeholders: z.array(PlaceholderSchema).default([]),
  /** Free-form hints for the adapting agent (e.g. "register in Program.cs"). */
  adaptation_notes: z.array(z.string()).default([]),
});

export type PatternMeta = z.infer<typeof PatternMetaSchema>;
export type PatternFile = z.infer<typeof PatternFileSchema>;
export type Placeholder = z.infer<typeof PlaceholderSchema>;

export interface LoadedPattern {
  meta: PatternMeta;
  /** Absolute path of the pattern folder. */
  dir: string;
  /** README.md content, or '' */
  doc: string;
  files: Array<PatternFile & { content: string }>;
}

/** Placeholders resolved automatically from the target project (no need to declare them). */
export const AUTO_PLACEHOLDERS = ['NAMESPACE', 'ROOT_NAMESPACE', 'PROJECT_NAME'] as const;
