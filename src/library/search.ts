import type { IndexEntry, PatternIndex } from './indexer.js';

/**
 * Lightweight BM25 search over the local index. Fields are weighted:
 * id/title/tags matter more than the long-form body. No external service,
 * no embeddings: instant and offline.
 */

const STOPWORDS = new Set([
  'a', 'an', 'and', 'the', 'of', 'for', 'to', 'in', 'on', 'with', 'by', 'or', 'is', 'it', 'be', 'as', 'at',
  'from', 'that', 'this', 'when', 'use', 'using', 'you', 'your', 'not',
  've', 'ile', 'icin', 'bir', 'bu', 'da', 'de', 'gibi', 'olan',
]);

const SYNONYMS: Record<string, string[]> = {
  retry: ['backoff', 'resilience'],
  backoff: ['retry'],
  error: ['exception', 'problem', 'hata'],
  hata: ['error', 'exception'],
  exception: ['error'],
  log: ['logging', 'logger'],
  logging: ['log', 'logger'],
  logger: ['log', 'logging'],
  correlation: ['trace', 'request-id'],
  http: ['httpclient', 'api'],
  middleware: ['pipeline'],
  interceptor: ['middleware', 'http'],
  csharp: ['dotnet', 'cs'],
  dotnet: ['csharp', 'aspnetcore'],
  ts: ['typescript'],
  typescript: ['ts'],
};

/** Fold Turkish characters so "hata yönetimi" matches "hata yonetimi". */
function fold(text: string): string {
  return text
    .toLowerCase()
    .replace(/ı/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '');
}

export function tokenize(text: string): string[] {
  const spaced = text.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  return fold(spaced)
    .split(/[^a-z0-9#+]+/)
    .map((t) => t.replace(/^#+|#+$/g, ''))
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map(stem);
}

function stem(token: string): string {
  if (token.length > 5 && token.endsWith('ing')) return token.slice(0, -3);
  if (token.length > 4 && token.endsWith('ies')) return token.slice(0, -3) + 'y';
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
  return token;
}

export interface SearchFilters {
  language?: string;
  framework?: string;
  tags?: string[];
}

export interface SearchHit {
  entry: IndexEntry;
  score: number;
  matched: string[];
}

const FIELD_WEIGHTS = { id: 3, title: 3, tags: 2.5, body: 1 } as const;
const K1 = 1.2;
const B = 0.75;

function matchesFilters(entry: IndexEntry, filters: SearchFilters): boolean {
  if (filters.language && fold(entry.language) !== fold(filters.language)) return false;
  if (filters.framework && fold(entry.framework ?? '') !== fold(filters.framework)) return false;
  if (filters.tags && filters.tags.length > 0) {
    const tags = new Set(entry.tags.map(fold));
    if (!filters.tags.every((t) => tags.has(fold(t)))) return false;
  }
  return true;
}

export function expandQuery(tokens: string[]): Map<string, number> {
  const weights = new Map<string, number>();
  for (const t of tokens) {
    weights.set(t, Math.max(weights.get(t) ?? 0, 1));
    for (const syn of SYNONYMS[t] ?? []) {
      for (const s of tokenize(syn)) weights.set(s, Math.max(weights.get(s) ?? 0, 0.4));
    }
  }
  return weights;
}

export function searchIndex(index: PatternIndex, query: string, filters: SearchFilters = {}, limit = 10): SearchHit[] {
  const candidates = index.entries.filter((e) => matchesFilters(e, filters));
  const queryTokens = tokenize(query);
  if (queryTokens.length === 0) {
    return candidates.slice(0, limit).map((entry) => ({ entry, score: 0, matched: [] }));
  }
  const weights = expandQuery(queryTokens);
  const N = candidates.length || 1;
  const allDocs = candidates.map((e) => [...e.terms.id, ...e.terms.title, ...e.terms.tags, ...e.terms.body]);
  const avgLen = allDocs.reduce((sum, d) => sum + d.length, 0) / N || 1;

  const df = new Map<string, number>();
  for (const doc of allDocs) {
    for (const term of new Set(doc)) df.set(term, (df.get(term) ?? 0) + 1);
  }

  const hits: SearchHit[] = [];
  candidates.forEach((entry, i) => {
    let score = 0;
    const matched = new Set<string>();
    const docLen = allDocs[i]!.length;
    for (const [term, qWeight] of weights) {
      const n = df.get(term) ?? 0;
      if (n === 0) continue;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      let tf = 0;
      for (const field of Object.keys(FIELD_WEIGHTS) as Array<keyof typeof FIELD_WEIGHTS>) {
        const count = entry.terms[field].filter((t) => t === term).length;
        tf += count * FIELD_WEIGHTS[field];
      }
      if (tf === 0) continue;
      matched.add(term);
      score += qWeight * idf * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * docLen) / avgLen)));
    }
    // Exact id match always wins.
    if (fold(entry.id) === fold(query.trim())) score += 100;
    if (score > 0) hits.push({ entry, score: Math.round(score * 1000) / 1000, matched: [...matched] });
  });

  hits.sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id));
  // Drop weak tail matches that only hit a synonym or a word deep in the docs.
  const floor = (hits[0]?.score ?? 0) * 0.1;
  return hits.filter((h) => h.score >= floor).slice(0, limit);
}
