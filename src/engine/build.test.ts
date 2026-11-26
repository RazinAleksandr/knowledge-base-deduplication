import { describe, expect, it } from 'vitest';
import { articleTexts, buildIndex, deserializeIndex, serializeIndex } from './build.ts';
import { checkDraft } from './draft.ts';
import { findPairs } from './pairs.ts';
import { projectMap } from './map.ts';
import { cosine, dot } from './vector.ts';
import { fakeEmbedder, fixtureArticles, fixtureKb } from './test-fixtures.ts';

describe('buildIndex', () => {
  it('embeds title, body and chunks with the right shapes', async () => {
    const emb = fakeEmbedder(64);
    const stages = new Set<string>();
    const idx = await buildIndex(fixtureKb, emb, {}, (p) => stages.add(p.stage));
    const n = fixtureArticles.length;
    expect(idx.model).toBe('fake/bow');
    expect(idx.title.length).toBe(n * 64);
    expect(idx.body.length).toBe(n * 64);
    expect(idx.chunks.length / 64).toBe(idx.chunkOwner.length);
    expect([...stages]).toEqual(['clean', 'title', 'body', 'chunks', 'facts']);
    // facts: one row per number-bearing sentence (a1/a2 mention "24 hours", the long ones "step N")
    expect(idx.facts!.length / 64).toBe(idx.factOwner!.length);
    expect(Array.from(idx.factOwner!)).toContain(0);
    // long articles get several chunks, owners are non-decreasing
    expect(idx.chunkOwner.filter((o) => o === 3).length).toBeGreaterThan(1);
    for (let i = 1; i < idx.chunkOwner.length; i++) expect(idx.chunkOwner[i]).toBeGreaterThanOrEqual(idx.chunkOwner[i - 1]);
    // empty body → zero vector, no chunks
    expect(Array.from(idx.body.subarray(5 * 64, 6 * 64)).every((x) => x === 0)).toBe(true);
    expect(Array.from(idx.chunkOwner).includes(5)).toBe(false);
  });

  it('reuses the body vector for single-chunk bodies instead of embedding twice', async () => {
    const emb = fakeEmbedder(32);
    const idx = await buildIndex(fixtureKb, emb);
    const c0 = Array.from(idx.chunkOwner).indexOf(0);
    expect(dot(idx.chunks, c0 * 32, idx.body, 0, 32)).toBeCloseTo(1, 5);
    const singleChunkBodies = fixtureArticles.filter((a) => articleTexts(a).chunks.length === 1).length;
    const totalTexts =
      fixtureArticles.filter((a) => a.title).length + fixtureArticles.filter((a) => a.body).length + idx.chunkOwner.length - singleChunkBodies + idx.factOwner!.length;
    expect(emb.texts).toBe(totalTexts);
  });

  it('can build only some levels', async () => {
    const idx = await buildIndex(fixtureKb, fakeEmbedder(16), { levels: ['title'] });
    expect(idx.title.length).toBe(6 * 16);
    expect(idx.body.length).toBe(0);
    expect(idx.chunks.length).toBe(0);
    expect(idx.facts).toBeUndefined();
  });

  it('finds the fixture duplicates', async () => {
    const idx = await buildIndex(fixtureKb, fakeEmbedder(256));
    const pairs = findPairs(idx, { threshold: 0.8, levels: ['title', 'body', 'chunks'] });
    const keys = pairs.map((p) => `${p.a}|${p.b}`);
    expect(keys).toContain('a1|a2');
    expect(keys).toContain('a4|a5');
    expect(pairs.find((p) => p.a === 'a4')!.lexical).toBeGreaterThan(0.8);
  });
});

describe('serializeIndex / deserializeIndex', () => {
  it('round-trips with small quantisation error and reorders articles by stored ids', async () => {
    const idx = await buildIndex(fixtureKb, fakeEmbedder(64));
    const buf = serializeIndex(idx);
    const floatBytes = (idx.title.length + idx.body.length + idx.chunks.length + idx.facts!.length) * 4;
    expect(buf.byteLength).toBeLessThan(floatBytes * 0.3 + 1024); // int8 + per-row scale + small JSON header
    const back = deserializeIndex(buf, [...fixtureArticles].reverse());
    expect(back.model).toBe(idx.model);
    expect(back.dim).toBe(64);
    expect(back.articles.map((a) => a.id)).toEqual(fixtureArticles.map((a) => a.id));
    expect(Array.from(back.chunkOwner)).toEqual(Array.from(idx.chunkOwner));
    expect(Array.from(back.factOwner!)).toEqual(Array.from(idx.factOwner!));
    for (const key of ['title', 'body', 'chunks', 'facts'] as const) {
      const m0 = idx[key]!;
      const m1 = back[key]!;
      expect(m1.length).toBe(m0.length);
      for (let r = 0; r < m0.length / 64; r++) {
        const a = m0.subarray(r * 64, (r + 1) * 64);
        const b = m1.subarray(r * 64, (r + 1) * 64);
        if (a.every((x) => x === 0)) expect(b.every((x) => x === 0)).toBe(true);
        else expect(cosine(a, b)).toBeGreaterThan(0.999);
      }
    }
    // pairs are the same after the round trip
    const k = (ps: ReturnType<typeof findPairs>) => ps.map((p) => `${p.a}|${p.b}`).sort();
    expect(k(findPairs(back, { threshold: 0.8 }))).toEqual(k(findPairs(idx, { threshold: 0.8 })));
  });

  it('rejects foreign buffers and missing articles', async () => {
    expect(() => deserializeIndex(new ArrayBuffer(16), fixtureArticles)).toThrow(/Not a Helplint index/);
    const buf = serializeIndex(await buildIndex(fixtureKb, fakeEmbedder(8)));
    expect(() => deserializeIndex(buf, fixtureArticles.slice(1))).toThrow(/a1/);
  });
});

describe('checkDraft', () => {
  it('ranks the duplicate article first and reports levels', async () => {
    const emb = fakeEmbedder(256);
    const idx = await buildIndex(fixtureKb, emb);
    const res = await checkDraft(idx, emb, { title: 'Reset password', body: 'Go to Settings > Security and click Reset password. The emailed link is valid for 24 hours.' }, { topK: 3, threshold: 0.7 });
    expect(res).toHaveLength(3);
    expect(['a1', 'a2']).toContain(res[0].id);
    expect(res[0].levels.title).toBeDefined();
    expect(res[0].levels.body).toBeDefined();
    expect(res[0].levels.chunk).toBeDefined();
    expect(res[0].match).toBe(true);
    for (let i = 1; i < res.length; i++) expect(res[i - 1].similarity).toBeGreaterThanOrEqual(res[i].similarity);
  });
  it('refuses a different embedding model', async () => {
    const idx = await buildIndex(fixtureKb, fakeEmbedder(16));
    await expect(checkDraft(idx, fakeEmbedder(16, 'other'), { title: 'x', body: 'y' })).rejects.toThrow(/index model/);
  });
});

describe('projectMap', () => {
  it('is deterministic and normalised to 0..1', async () => {
    const kb = {
      ...fixtureKb,
      articles: Array.from({ length: 20 }, (_, i) => ({ id: `p${i}`, title: `Topic ${i % 4} article`, body: `About topic ${i % 4}: details ${i}.` })),
    };
    const idx = await buildIndex(kb, fakeEmbedder(32), { levels: ['title', 'body'] });
    const a = projectMap(idx);
    const b = projectMap(idx);
    expect(a).toEqual(b);
    expect(a).toHaveLength(20);
    for (const p of a) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(1);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(1);
    }
    expect(Math.min(...a.map((p) => p.x))).toBe(0);
    expect(Math.max(...a.map((p) => p.y))).toBe(1);
  });
  it('handles tiny knowledge bases', async () => {
    const one = await buildIndex({ ...fixtureKb, articles: fixtureArticles.slice(0, 1) }, fakeEmbedder(8));
    expect(projectMap(one)).toEqual([{ x: 0.5, y: 0.5 }]);
    const three = await buildIndex({ ...fixtureKb, articles: fixtureArticles.slice(0, 3) }, fakeEmbedder(8));
    expect(projectMap(three)).toHaveLength(3);
  });
});
