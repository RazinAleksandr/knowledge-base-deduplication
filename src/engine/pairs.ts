/** Candidate-pair search, no-LLM heuristics, clustering and the health score. */
import type { Article, Pair, PairKind, Verdict } from './types.ts';
import type { Index } from './build.ts';
import type { Level } from './models.ts';
import { getTuning } from './models.ts';
import { factsOf } from './build.ts';
import { cleanText, jaccard, numberSignature, shingles } from './text.ts';
import { selfSimilarPairs } from './vector.ts';

export interface FindPairsOptions {
  /** one cosine threshold for every level (default: per-level thresholds calibrated for index.model) */
  threshold?: number;
  /** per-level thresholds; win over `threshold` */
  thresholds?: Partial<Record<Level, number>>;
  /** shift every calibrated threshold by this amount (a "sensitivity" slider: −0.02 = more candidates). Ignored when `threshold` is set. */
  offset?: number;
  /** keep at most this many partners per article per level (by similarity), default 10 */
  topK?: number;
  /** levels to search, default: the model's `pairLevels` (body, chunks, facts — title is a weak signal) */
  levels?: Level[];
}

/** Two sentences, one from each article, that say nearly the same thing but with different numbers. */
export interface FactEvidence {
  /** sentence from article a */
  a: string;
  /** sentence from article b */
  b: string;
  similarity: number;
}

/** A Pair as returned by findPairs: may carry number-mismatch evidence from the facts level. */
export type CandidatePair = Pair & { facts?: FactEvidence[] };

const LEVEL_KEY: Record<Exclude<Level, 'facts'>, keyof Pair['levels']> = { title: 'title', body: 'body', chunks: 'chunk' };

function matrixFor(index: Index, level: Level): { m: Float32Array; owner?: Int32Array } {
  if (level === 'title') return { m: index.title };
  if (level === 'body') return { m: index.body };
  if (level === 'chunks') return { m: index.chunks, owner: index.chunkOwner };
  return { m: index.facts ?? new Float32Array(0), owner: index.factOwner };
}

const round4 = (x: number) => Math.round(x * 1e4) / 1e4;

/** Text used for the lexical (word-shingle Jaccard) overlap of an article. */
export function lexicalText(a: Article): string {
  return `${cleanText(a.title)}\n${cleanText(a.body)}`;
}

/** Resolves a fact row to its sentence text (recomputed from the article, cached). */
function factTexts(index: Index): (row: number) => string | null {
  const owner = index.factOwner ?? new Int32Array(0);
  const start = new Map<number, number>();
  owner.forEach((o, i) => {
    if (!start.has(o)) start.set(o, i);
  });
  const cache = new Map<number, string[] | null>();
  return (row) => {
    const o = owner[row];
    let list = cache.get(o);
    if (list === undefined) {
      const f = factsOf(index.articles[o]);
      const count = owner.filter((x) => x === o).length;
      list = f.length === count ? f : null; // article changed since the index was built
      cache.set(o, list);
    }
    return list ? (list[row - start.get(o)!] ?? null) : null;
  };
}

/**
 * Brute-force cosine search over the index levels (legacy-style multi-level search):
 * a pair is a candidate if ANY level is above its threshold. Per pair we keep the best similarity,
 * the per-level cosines that matched, the lexical overlap and — from the facts level — the most similar
 * sentence pairs whose numbers differ (`facts`, the raw material of a contradiction).
 * Pairs are ordered a < b by position in the knowledge base; result sorted by similarity desc.
 */
export function findPairs(index: Index, opts: FindPairsOptions = {}): CandidatePair[] {
  const tuning = getTuning(index.model);
  const levels = opts.levels ?? tuning.pairLevels;
  const topK = opts.topK ?? 10;
  const n = index.articles.length;
  const { dim } = index;
  const found = new Map<number, Pair['levels']>();
  const evidence = new Map<number, FactEvidence[]>();

  for (const level of levels) {
    const { m, owner } = matrixFor(index, level);
    if (!m.length || !dim) continue;
    const t = opts.thresholds?.[level] ?? opts.threshold ?? tuning.thresholds[level] + (opts.offset ?? 0);

    // article-pair → best cosine at this level
    const best = new Map<number, number>();
    if (owner) {
      const text = level === 'facts' ? factTexts(index) : null;
      for (const { i, j, sim } of selfSimilarPairs(m, dim, t, (ci, cj) => owner[ci] === owner[cj])) {
        const a = Math.min(owner[i], owner[j]);
        const b = Math.max(owner[i], owner[j]);
        const key = a * n + b;
        if (text) {
          // facts: only sentence pairs that state different numbers
          const ti = text(i);
          const tj = text(j);
          if (ti === null || tj === null || numberSignature(ti) === numberSignature(tj)) continue;
          const ev = evidence.get(key) ?? [];
          const [ta, tb] = owner[i] === a ? [ti, tj] : [tj, ti];
          if (!ev.some((e) => e.a === ta || e.b === tb)) ev.push({ a: ta, b: tb, similarity: round4(sim) });
          ev.sort((x, y) => y.similarity - x.similarity);
          evidence.set(key, ev.slice(0, 3));
        }
        if ((best.get(key) ?? -1) < sim) best.set(key, sim);
      }
    } else {
      for (const { i, j, sim } of selfSimilarPairs(m, dim, t)) best.set(i * n + j, sim);
    }

    // top-K partners per article (a pair survives if it is in the top-K of either side)
    const partners = new Map<number, { key: number; sim: number }[]>();
    for (const [key, sim] of best) {
      const a = Math.floor(key / n);
      const b = key % n;
      for (const x of [a, b]) {
        let list = partners.get(x);
        if (!list) partners.set(x, (list = []));
        list.push({ key, sim });
      }
    }
    const keep = new Set<number>();
    for (const list of partners.values()) {
      list.sort((p, q) => q.sim - p.sim);
      for (let r = 0; r < Math.min(topK, list.length); r++) keep.add(list[r].key);
    }

    for (const key of keep) {
      let lv = found.get(key);
      if (!lv) found.set(key, (lv = {}));
      if (level !== 'facts') lv[LEVEL_KEY[level]] = round4(best.get(key)!);
    }
    if (level === 'facts') for (const key of [...evidence.keys()]) if (!keep.has(key)) evidence.delete(key);
  }

  const shingleCache = new Map<number, Set<number>>();
  const sh = (i: number) => {
    let s = shingleCache.get(i);
    if (!s) shingleCache.set(i, (s = shingles(lexicalText(index.articles[i]))));
    return s;
  };

  const pairs: CandidatePair[] = [];
  for (const [key, lv] of found) {
    const a = Math.floor(key / n);
    const b = key % n;
    const ev = evidence.get(key);
    const values = Object.values(lv).filter((v): v is number => typeof v === 'number');
    if (ev?.length) values.push(ev[0].similarity);
    const pair: CandidatePair = {
      a: index.articles[a].id,
      b: index.articles[b].id,
      similarity: Math.max(...values),
      levels: lv,
      lexical: round4(jaccard(sh(a), sh(b))),
    };
    if (ev?.length) pair.facts = ev;
    pairs.push(pair);
  }
  pairs.sort((p, q) => q.similarity - p.similarity || q.lexical - p.lexical);
  return pairs;
}

// ------------------------------------------------------------------ heuristics

/** For a duplicate pair: keep the newer article; if dates are equal/missing, the longer one. */
export function chooseKeep(a: Article, b: Article): string {
  const ta = a.updatedAt ? Date.parse(a.updatedAt) : NaN;
  const tb = b.updatedAt ? Date.parse(b.updatedAt) : NaN;
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta > tb ? a.id : b.id;
  if (Number.isFinite(ta) !== Number.isFinite(tb)) return Number.isFinite(ta) ? a.id : b.id;
  return cleanText(b.body).length > cleanText(a.body).length ? b.id : a.id;
}

export interface HeuristicOptions {
  /** embedding model of the index — selects calibrated thresholds */
  model?: string;
  duplicateSimilarity?: number;
  nearCopyLexical?: number;
  /** call it a conflict when a number-mismatch sentence pair has cosine ≥ this (default: model tuning; off if unset) */
  conflictFacts?: number;
  /** the knowledge base, so `keep` can be filled for duplicates */
  articles?: Article[];
}

/**
 * Verdict without an LLM. Near-copies (high word-shingle overlap) and pairs whose body or chunk
 * cosine is very high are duplicates. If the model tuning enables it, a very similar sentence pair with
 * different numbers is a (low-confidence) conflict. Everything else is 'related'.
 */
export function heuristicVerdict(pair: Pair, opts: HeuristicOptions = {}): Verdict {
  const tuning = getTuning(opts.model);
  const dupSim = opts.duplicateSimilarity ?? tuning.duplicateSimilarity;
  const nearCopy = opts.nearCopyLexical ?? tuning.nearCopyLexical;
  const conflictFacts = opts.conflictFacts ?? tuning.conflictFacts ?? Infinity;
  const facts = (pair as CandidatePair).facts;
  const quote = (s: string) => `“${s.length > 90 ? s.slice(0, 87) + '…' : s}”`;
  const content = Math.max(pair.levels.body ?? 0, pair.levels.chunk ?? 0);
  let keep: string | undefined;
  if (opts.articles) {
    const a = opts.articles.find((x) => x.id === pair.a);
    const b = opts.articles.find((x) => x.id === pair.b);
    if (a && b) keep = chooseKeep(a, b);
  }
  if (pair.lexical >= nearCopy) {
    return {
      kind: 'duplicate',
      confidence: round2(Math.min(0.99, 0.7 + 0.3 * pair.lexical)),
      reason: `Near-identical text: ${Math.round(pair.lexical * 100)}% of three-word phrases are shared.`,
      keep,
      model: 'heuristic',
    };
  }
  if (facts?.length && facts[0].similarity >= conflictFacts) {
    return {
      kind: 'conflict',
      confidence: 0.5,
      reason: `Nearly the same sentence states different numbers: ${quote(facts[0].a)} vs ${quote(facts[0].b)}.`,
      conflicts: facts.map(({ a, b }) => ({ a, b })),
      model: 'heuristic',
    };
  }
  if (content >= dupSim) {
    return {
      kind: 'duplicate',
      confidence: round2(Math.min(0.9, 0.55 + (content - dupSim) * 5)),
      reason: `The article bodies are almost the same in meaning (cosine ${content.toFixed(2)}).`,
      keep,
      model: 'heuristic',
    };
  }
  const lv = describeLevels(pair);
  return {
    kind: 'related',
    confidence: 0.5,
    reason: facts?.length
      ? `Similar sentences state different numbers (${quote(facts[0].a)} vs ${quote(facts[0].b)}). Run the AI check to confirm a contradiction.`
      : `Similar topic (${lv}). Run the AI check to tell duplicates, conflicts and merely related articles apart.`,
    model: 'heuristic',
  };
}

function round2(x: number) {
  return Math.round(x * 100) / 100;
}

function describeLevels(p: Pair): string {
  const parts: string[] = [];
  if (p.levels.title !== undefined) parts.push(`title ${p.levels.title.toFixed(2)}`);
  if (p.levels.body !== undefined) parts.push(`body ${p.levels.body.toFixed(2)}`);
  if (p.levels.chunk !== undefined) parts.push(`passage ${p.levels.chunk.toFixed(2)}`);
  const f = (p as CandidatePair).facts;
  if (f?.length) parts.push(`sentence ${f[0].similarity.toFixed(2)}`);
  return parts.join(', ') || `similarity ${p.similarity.toFixed(2)}`;
}

/** Copies of `pairs` where every pair without a verdict gets heuristicVerdict (calibrated for `opts.model`). */
export function withHeuristicVerdicts(pairs: Pair[], opts: HeuristicOptions = {}): Pair[] {
  return pairs.map((p) => (p.verdict ? p : { ...p, verdict: heuristicVerdict(p, opts) }));
}

/** The verdict kind of a pair; pairs not judged yet get the heuristic verdict. */
export function pairKind(p: Pair, model?: string): PairKind {
  return (p.verdict ?? heuristicVerdict(p, { model })).kind;
}

// ------------------------------------------------------------------ clusters

/**
 * Union-find over pairs whose verdict kind is in `kinds` (default: duplicates).
 * Pairs without a verdict use heuristicVerdict. Returns groups of ≥ 2 ids, largest first.
 */
export function clusters(pairs: Pair[], kinds: PairKind[] = ['duplicate']): string[][] {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let c = x;
    while (c !== r) {
      const next = parent.get(c)!;
      parent.set(c, r);
      c = next;
    }
    return r;
  };
  const want = new Set(kinds);
  for (const p of pairs) {
    if (!want.has(pairKind(p))) continue;
    for (const x of [p.a, p.b]) if (!parent.has(x)) parent.set(x, x);
    const ra = find(p.a);
    const rb = find(p.b);
    if (ra !== rb) parent.set(ra, rb);
  }
  const groups = new Map<string, string[]>();
  for (const x of parent.keys()) {
    const r = find(x);
    let g = groups.get(r);
    if (!g) groups.set(r, (g = []));
    g.push(x);
  }
  const collator = new Intl.Collator('en', { numeric: true });
  return [...groups.values()]
    .filter((g) => g.length > 1)
    .map((g) => g.sort(collator.compare))
    .sort((x, y) => y.length - x.length || collator.compare(x[0], y[0]));
}

// ------------------------------------------------------------------ health score

/**
 * Knowledge-base health, 0..100 (100 = no duplicates, no conflicts).
 *   redundant = Σ over duplicate clusters (size − 1)   — articles that could be merged away
 *   penalty   = redundant + 2 × conflicts              — a contradiction misleads readers, so it weighs double
 *   score     = round(100 × max(0, 1 − penalty / articles))
 * `related` pairs are informational and do not lower the score. Unjudged pairs use heuristicVerdict.
 */
export function healthScore(
  articles: number,
  pairs: Pair[],
): { score: number; duplicates: number; conflicts: number; related: number } {
  let duplicates = 0;
  let conflicts = 0;
  let related = 0;
  for (const p of pairs) {
    const k = pairKind(p);
    if (k === 'duplicate') duplicates++;
    else if (k === 'conflict') conflicts++;
    else if (k === 'related') related++;
  }
  const redundant = clusters(pairs, ['duplicate']).reduce((s, g) => s + g.length - 1, 0);
  const penalty = redundant + 2 * conflicts;
  const score = articles > 0 ? Math.round(100 * Math.max(0, 1 - penalty / articles)) : 100;
  return { score, duplicates, conflicts, related };
}
