import type { LoadedPattern } from './schema.js';

const PLACEHOLDER_RE = /\{\{\s*([A-Z][A-Z0-9_]*)\s*\}\}/g;

export function findPlaceholders(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(PLACEHOLDER_RE)) found.add(match[1]!);
  return [...found];
}

/** Replace {{NAME}} markers. Unknown markers are left untouched and reported. */
export function renderTemplate(text: string, vars: Record<string, string>): { output: string; missing: string[] } {
  const missing = new Set<string>();
  const output = text.replace(PLACEHOLDER_RE, (whole, name: string) => {
    if (Object.prototype.hasOwnProperty.call(vars, name)) return vars[name]!;
    missing.add(name);
    return whole;
  });
  return { output, missing: [...missing] };
}

/** Merge pattern defaults < auto-detected values < user-provided values. */
export function resolveVars(
  pattern: LoadedPattern,
  auto: Record<string, string>,
  user: Record<string, string>,
): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const p of pattern.meta.placeholders) {
    if (p.default !== undefined) vars[p.name] = p.default;
  }
  return { ...vars, ...stripEmpty(auto), ...user };
}

function stripEmpty(obj: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== ''));
}

export function parseVarAssignments(pairs: string[] = []): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of pairs) {
    const eq = pair.indexOf('=');
    if (eq <= 0) throw new Error(`Invalid --set "${pair}". Use NAME=value.`);
    out[pair.slice(0, eq).trim()] = pair.slice(eq + 1);
  }
  return out;
}
