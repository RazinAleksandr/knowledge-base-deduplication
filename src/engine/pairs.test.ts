import { describe, expect, it } from 'vitest';
import type { Article, Pair } from './types.ts';
import type { Index } from './build.ts';
import { chooseKeep, clusters, findPairs, healthScore, heuristicVerdict, withHeuristicVerdicts } from './pairs.ts';
import { normalize, stack } from './vector.ts';

const v = (...xs: number[]) => normalize(Float32Array.from(xs));

/** Hand-built 4-article index in 3-D so every cosine is known. */
function syntheticIndex(): Index {
  const articles: Article[] = [
    { id: 'z-first', title: 'Reset password', body: 'Go to settings and click reset password to get an email link.' },
    { id: 'b', title: 'Password reset', body: 'Go to settings and click reset password to get an email link.' },
    { id: 'c', title: 'Billing', body: 'Invoices are sent monthly.' },
    { id: 'd', title: 'Other', body: 'Unrelated text about the mobile app.' },
  ];
  const dim = 3;
  return {
    model: 'test/model',
    dim,
    articles,
    // titles: 0 & 1 almost identical, 2 close to 3
    title: stack([v(1, 0, 0), v(0.99, 0.14, 0), v(0, 1, 0), v(0, 0.95, 0.31)], dim),
    // bodies: 0 & 1 similar
    body: stack([v(1, 0.1, 0), v(1, 0.12, 0), v(0, 0, 1), v(0.6, 0, 0.8)], dim),
    // chunks: article 2 and 3 share one near-identical chunk; two chunks of article 0 are identical (must be skipped)
    chunks: stack([v(1, 0, 0), v(1, 0, 0), v(0.2, 0.2, 0.9), v(0, 1, 0), v(0, 1, 0.02)], dim),
    chunkOwner: Int32Array.from([0, 0, 1, 2, 3]),
  };
}

describe('findPairs', () => {
  it('aggregates levels per pair, keeps KB order a<b and computes lexical overlap', () => {
    const pairs = findPairs(syntheticIndex(), { threshold: 0.9, levels: ['title', 'body', 'chunks'] });
    const byKey = new Map(pairs.map((p) => [`${p.a}|${p.b}`, p]));
    const p01 = byKey.get('z-first|b')!;
    expect(p01).toBeDefined(); // ordered by KB position, not by id string
    expect(p01.levels.title).toBeCloseTo(0.99, 2);
    expect(p01.levels.body).toBeCloseTo(1, 2);
    expect(p01.levels.chunk).toBeUndefined();
    expect(p01.similarity).toBe(Math.max(p01.levels.title!, p01.levels.body!));
    expect(p01.lexical).toBeGreaterThan(0.6);

    const p23 = byKey.get('c|d')!;
    expect(p23.levels.title).toBeCloseTo(0.95, 2);
    expect(p23.levels.chunk).toBeCloseTo(1, 2);
    expect(p23.levels.body).toBeUndefined();
    expect(p23.lexical).toBe(0);

    // same-article chunks never produce a self pair; every pair appears once
    expect(pairs.every((p) => p.a !== p.b)).toBe(true);
    expect(new Set(pairs.map((p) => `${p.a}|${p.b}`)).size).toBe(pairs.length);
    // sorted by similarity desc
    for (let i = 1; i < pairs.length; i++) expect(pairs[i - 1].similarity).toBeGreaterThanOrEqual(pairs[i].similarity);
  });

  it('respects per-level thresholds and level selection', () => {
    const idx = syntheticIndex();
    expect(findPairs(idx, { threshold: 0.9, levels: ['body'] }).map((p) => `${p.a}|${p.b}`)).toEqual(['z-first|b']);
    const onlyChunks = findPairs(idx, { thresholds: { title: 2, body: 2, chunks: 0.99 }, levels: ['title', 'body', 'chunks'] });
    // default levels skip the title (a weak signal)
    expect(findPairs(idx, { threshold: 0.94 }).every((p) => p.levels.title === undefined)).toBe(true);
    expect(onlyChunks.map((p) => `${p.a}|${p.b}`)).toEqual(['c|d']);
    expect(findPairs(idx, { threshold: 1.01 })).toEqual([]);
  });

  it('topK limits partners per article', () => {
    const dim = 2;
    const n = 6;
    const index: Index = {
      model: 'm',
      dim,
      articles: Array.from({ length: n }, (_, i) => ({ id: `x${i}`, title: `t${i}`, body: `b${i}` })),
      title: stack(Array.from({ length: n }, () => v(1, 0)), dim),
      body: new Float32Array(0),
      chunks: new Float32Array(0),
      chunkOwner: new Int32Array(0),
    };
    expect(findPairs(index, { threshold: 0.5, levels: ['title'] }).length).toBe(15);
    // with topK = 1 every article keeps one partner (ties keep KB order) → far fewer pairs
    expect(findPairs(index, { threshold: 0.5, topK: 1, levels: ['title'] }).length).toBeLessThan(15);
  });
});

describe('heuristicVerdict', () => {
  const base: Pair = { a: 'a', b: 'b', similarity: 0.9, levels: { title: 0.9 }, lexical: 0.1 };
  it('near-copies are duplicates', () => {
    const v1 = heuristicVerdict({ ...base, lexical: 0.8 }, { nearCopyLexical: 0.5 });
    expect(v1.kind).toBe('duplicate');
    expect(v1.model).toBe('heuristic');
    expect(v1.confidence).toBeGreaterThan(0.8);
  });
  it('very high body similarity is a duplicate, the rest is related', () => {
    expect(heuristicVerdict({ ...base, levels: { body: 0.97 } }, { duplicateSimilarity: 0.95 }).kind).toBe('duplicate');
    expect(heuristicVerdict({ ...base, levels: { chunk: 0.96 } }, { duplicateSimilarity: 0.95 }).kind).toBe('duplicate');
    // a title-only match is never enough
    expect(heuristicVerdict({ ...base, similarity: 0.99, levels: { title: 0.99 } }, { duplicateSimilarity: 0.95 }).kind).toBe('related');
    const r = heuristicVerdict(base, { duplicateSimilarity: 0.95 });
    expect(r.kind).toBe('related');
    expect(r.reason).toMatch(/title 0\.90/);
  });
  it('fills keep with the newer article when articles are given', () => {
    const articles: Article[] = [
      { id: 'a', title: 'x', body: 'short', updatedAt: '2025-01-01' },
      { id: 'b', title: 'x', body: 'much longer body text', updatedAt: '2024-01-01' },
    ];
    expect(heuristicVerdict({ ...base, lexical: 0.9 }, { articles }).keep).toBe('a');
    expect(chooseKeep({ ...articles[0], updatedAt: undefined }, { ...articles[1], updatedAt: undefined })).toBe('b');
  });
  it('withHeuristicVerdicts only fills missing verdicts', () => {
    const judged: Pair = { ...base, verdict: { kind: 'conflict', confidence: 1, reason: 'x', model: 'llm' } };
    const out = withHeuristicVerdicts([judged, base]);
    expect(out[0].verdict!.kind).toBe('conflict');
    expect(out[1].verdict!.model).toBe('heuristic');
  });
});

const P = (a: string, b: string, kind: Pair['verdict'] extends infer V ? (V extends { kind: infer K } ? K : never) : never): Pair => ({
  a,
  b,
  similarity: 0.9,
  levels: {},
  lexical: 0,
  verdict: { kind, confidence: 1, reason: '', model: 't' },
});

describe('clusters (union-find)', () => {
  it('groups transitive duplicates and ignores other kinds', () => {
    const pairs = [P('a1', 'a2', 'duplicate'), P('a2', 'a3', 'duplicate'), P('b1', 'b2', 'duplicate'), P('a3', 'b1', 'related'), P('c1', 'c2', 'conflict')];
    expect(clusters(pairs)).toEqual([['a1', 'a2', 'a3'], ['b1', 'b2']]);
    expect(clusters(pairs, ['conflict'])).toEqual([['c1', 'c2']]);
    expect(clusters(pairs, ['duplicate', 'related'])).toEqual([['a1', 'a2', 'a3', 'b1', 'b2']]);
    expect(clusters([])).toEqual([]);
  });
  it('sorts ids naturally (a2 before a10)', () => {
    expect(clusters([P('a10', 'a2', 'duplicate')])).toEqual([['a2', 'a10']]);
  });
});

describe('healthScore', () => {
  it('is 100 for a clean knowledge base', () => {
    expect(healthScore(10, [])).toEqual({ score: 100, duplicates: 0, conflicts: 0, related: 0 });
    expect(healthScore(0, []).score).toBe(100);
  });
  it('penalises redundant articles and (double) conflicts, not related pairs', () => {
    const pairs = [P('a', 'b', 'duplicate'), P('b', 'c', 'duplicate'), P('a', 'c', 'duplicate'), P('x', 'y', 'conflict'), P('p', 'q', 'related')];
    // redundant = 3-article cluster → 2; penalty = 2 + 2×1 = 4 → 1 − 4/20 = 0.8
    expect(healthScore(20, pairs)).toEqual({ score: 80, duplicates: 3, conflicts: 1, related: 1 });
    expect(healthScore(3, pairs).score).toBe(0);
  });
});

describe('facts level', () => {
  it('pairs articles whose similar sentences state different numbers, with evidence', async () => {
    const { buildIndex } = await import('./build.ts');
    const { fakeEmbedder } = await import('./test-fixtures.ts');
    const articles: Article[] = [
      { id: 'limits', title: 'Member limit', body: 'Troubleshooting adding people. The Free plan includes up to 5 active members. Deactivate someone to free a spot.' },
      { id: 'plans', title: 'Plans', body: 'Compare plans here. The Free plan includes up to 10 active members. Pro has unlimited members and locations.' },
      { id: 'same', title: 'Plans copy', body: 'Pricing details elsewhere. The Free plan includes up to 10 active members. Business adds single sign-on.' },
    ];
    const emb = fakeEmbedder(512);
    const idx = await buildIndex({ name: 'x', source: 't', articles }, emb);
    expect(idx.factOwner!.length).toBe(3);
    const pairs = findPairs(idx, { thresholds: { body: 2, chunks: 2, facts: 0.6 } });
    const keys = pairs.map((p) => `${p.a}|${p.b}`);
    // 5 vs 10 differ → candidates; "plans" and "same" state the same number → not a fact candidate
    expect(keys).toContain('limits|plans');
    expect(keys).toContain('limits|same');
    expect(keys).not.toContain('plans|same');
    const p = pairs.find((x) => x.a === 'limits' && x.b === 'plans')!;
    expect(p.facts![0]).toMatchObject({ a: 'The Free plan includes up to 5 active members.', b: 'The Free plan includes up to 10 active members.' });
    expect(p.similarity).toBe(p.facts![0].similarity);
    expect(p.levels).toEqual({});
    // heuristic: related with a hint by default, conflict when enabled
    expect(heuristicVerdict(p, { model: 'unknown' }).kind).toBe('related');
    expect(heuristicVerdict(p, { model: 'unknown' }).reason).toMatch(/different numbers/);
    const c = heuristicVerdict(p, { conflictFacts: 0.6 });
    expect(c.kind).toBe('conflict');
    expect(c.conflicts![0].a).toMatch(/5 active/);
  });

  it('ignores fact rows when the article changed after indexing (fact count differs)', async () => {
    const { buildIndex } = await import('./build.ts');
    const { fakeEmbedder } = await import('./test-fixtures.ts');
    const articles: Article[] = [
      { id: 'x', title: 'X', body: 'Links expire after 24 hours.' },
      { id: 'y', title: 'Y', body: 'Links expire after 60 minutes.' },
    ];
    const idx = await buildIndex({ name: 'x', source: 't', articles }, fakeEmbedder(256));
    expect(findPairs(idx, { thresholds: { body: 2, chunks: 2, facts: 0.3 } })).toHaveLength(1);
    const changed = { ...idx, articles: [articles[0], { ...articles[1], body: 'Links expire after 60 minutes. Codes expire after 10 minutes.' }] };
    expect(findPairs(changed, { thresholds: { body: 2, chunks: 2, facts: 0.3 } })).toHaveLength(0);
  });
});
