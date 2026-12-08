/** Small text helpers shared across modules. */

export function truncateMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  const half = Math.floor((max - 40) / 2);
  return `${text.slice(0, half)}\n\n… [${text.length - 2 * half} chars truncated] …\n\n${text.slice(-half)}`;
}

export function truncateTail(text: string, max: number): string {
  if (text.length <= max) return text;
  return `… [${text.length - max} chars truncated] …\n${text.slice(-max)}`;
}

export function slugify(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

/**
 * Extract the first JSON object from an LLM answer. Accepts raw JSON,
 * ```json fenced blocks, or JSON embedded in prose.
 */
export function extractJsonObject(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidates = [fenced?.[1], text];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const trimmed = candidate.trim();
    try {
      return JSON.parse(trimmed);
    } catch {
      const start = trimmed.indexOf('{');
      const end = trimmed.lastIndexOf('}');
      if (start !== -1 && end > start) {
        try {
          return JSON.parse(trimmed.slice(start, end + 1));
        } catch {
          // try next candidate
        }
      }
    }
  }
  throw new Error('No valid JSON object found in model output');
}

export function parseLineRange(range: string | undefined): { start: number; end: number } | undefined {
  if (!range) return undefined;
  const match = /^(\d+)\s*[-:]\s*(\d+)$/.exec(range.trim());
  if (!match) throw new Error(`Invalid line range "${range}". Use e.g. 10-80.`);
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (start < 1 || end < start) throw new Error(`Invalid line range "${range}".`);
  return { start, end };
}

export function expandHome(p: string): string {
  if (p === '~') return process.env.HOME ?? p;
  if (p.startsWith('~/')) return `${process.env.HOME ?? ''}${p.slice(1)}`;
  return p;
}
