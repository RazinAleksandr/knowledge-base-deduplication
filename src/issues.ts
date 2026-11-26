import type { Article, Pair, PairKind } from './engine/types.ts';

/** What the user acts on: one conflict, one group of duplicates, or one pair of related articles. */
export interface Issue {
  key: string;
  kind: Exclude<PairKind, 'distinct'>;
  ids: string[];
  pairs: Pair[];
  /** best similarity in the issue */
  similarity: number;
  /** suggested article to keep (duplicates) */
  keep?: string;
}

const kindOf = (p: Pair): PairKind => p.verdict?.kind ?? 'related';

/** Conflicts first (they make a bot answer wrongly), then duplicate groups (union of duplicate pairs), then related pairs. */
export function buildIssues(pairs: Pair[], articles: Article[]): Issue[] {
  const byId = new Map(articles.map((a) => [a.id, a]));
  const issues: Issue[] = [];

  for (const p of pairs.filter((x) => kindOf(x) === 'conflict')) {
    issues.push({ key: `c:${p.a}|${p.b}`, kind: 'conflict', ids: [p.a, p.b], pairs: [p], similarity: p.similarity });
  }

  // Duplicate groups: union-find over duplicate pairs.
  const dup = pairs.filter((x) => kindOf(x) === 'duplicate');
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)!)!);
      x = parent.get(x)!;
    }
    return x;
  };
  for (const p of dup) {
    for (const id of [p.a, p.b]) if (!parent.has(id)) parent.set(id, id);
    parent.set(find(p.a), find(p.b));
  }
  const groups = new Map<string, Pair[]>();
  for (const p of dup) {
    const r = find(p.a);
    groups.set(r, [...(groups.get(r) ?? []), p]);
  }
  for (const ps of groups.values()) {
    const ids = [...new Set(ps.flatMap((p) => [p.a, p.b]))];
    // Keep: what the model suggested most often, else the most recently updated, else the longest.
    const votes = new Map<string, number>();
    for (const p of ps) if (p.verdict?.keep && ids.includes(p.verdict.keep)) votes.set(p.verdict.keep, (votes.get(p.verdict.keep) ?? 0) + 1);
    const keep =
      [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ??
      [...ids].sort((x, y) => {
        const a = byId.get(x);
        const b = byId.get(y);
        return (b?.updatedAt ?? '').localeCompare(a?.updatedAt ?? '') || (b?.body.length ?? 0) - (a?.body.length ?? 0);
      })[0];
    ids.sort((x, y) => (x === keep ? -1 : y === keep ? 1 : 0));
    issues.push({ key: `d:${ids.join('|')}`, kind: 'duplicate', ids, pairs: ps, similarity: Math.max(...ps.map((p) => p.similarity)), keep });
  }

  for (const p of pairs.filter((x) => kindOf(x) === 'related')) {
    issues.push({ key: `r:${p.a}|${p.b}`, kind: 'related', ids: [p.a, p.b], pairs: [p], similarity: p.similarity });
  }

  const order = { conflict: 0, duplicate: 1, related: 2 };
  return issues.sort((a, b) => order[a.kind] - order[b.kind] || b.similarity - a.similarity);
}

/** Articles that could be removed or redirected if every duplicate group kept one article. */
export const removable = (issues: Issue[]) => issues.filter((i) => i.kind === 'duplicate').reduce((n, i) => n + i.ids.length - 1, 0);

/** Sentences of `text` that also appear (nearly) in `other` — for highlighting in the comparison view. */
export function sharedSentences(text: string, other: string): { text: string; shared: boolean }[] {
  const split = (s: string) => s.split(/(?<=[.!?。])\s+|\n+/).filter((x) => x.trim());
  const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const others = split(other).map(words);
  return split(text).map((sent) => {
    const w = words(sent);
    if (w.size < 4) return { text: sent, shared: false };
    const best = Math.max(0, ...others.map((o) => [...w].filter((x) => o.has(x)).length / Math.max(w.size, o.size)));
    return { text: sent, shared: best >= 0.6 };
  });
}
