import { describe, expect, it } from 'vitest';
import { cosine, dot, normalize, selfSimilarPairs, similarities, stack, topK } from './vector.ts';
import { seededRandom } from './map.ts';

function randomUnit(rand: () => number, dim: number): Float32Array {
  const v = new Float32Array(dim);
  for (let i = 0; i < dim; i++) v[i] = rand() * 2 - 1;
  return normalize(v);
}

describe('vector helpers', () => {
  it('cosine / dot / normalize', () => {
    expect(cosine([1, 0], [0, 1])).toBe(0);
    expect(cosine([1, 2, 3], [2, 4, 6])).toBeCloseTo(1, 6);
    expect(cosine([1, 0], [-1, 0])).toBeCloseTo(-1, 6);
    expect(cosine([0, 0], [1, 1])).toBe(0);
    const v = normalize(Float32Array.from([3, 4]));
    expect(Array.from(v)).toEqual([expect.closeTo(0.6, 6), expect.closeTo(0.8, 6)]);
    expect(Array.from(normalize(new Float32Array(3)))).toEqual([0, 0, 0]);
    const a = Float32Array.from([1, 2, 3, 4, 5]);
    expect(dot(a, 0, a, 0, 5)).toBe(55);
  });

  it('topK returns indices of the largest values, descending', () => {
    expect(topK([0.1, 0.9, 0.5, 0.7, 0.3], 3)).toEqual([1, 3, 2]);
    expect(topK([0.2, 0.1], 5)).toEqual([0, 1]);
    expect(topK([], 3)).toEqual([]);
  });

  it('selfSimilarPairs matches a naive O(n²) scan on random vectors (blocked loops)', () => {
    const rand = seededRandom(7);
    const dim = 16;
    const rows = Array.from({ length: 150 }, () => randomUnit(rand, dim));
    const m = stack(rows, dim);
    const naive: string[] = [];
    for (let i = 0; i < rows.length; i++)
      for (let j = i + 1; j < rows.length; j++) if (cosine(rows[i], rows[j]) >= 0.6) naive.push(`${i}-${j}`);
    const fast = selfSimilarPairs(m, dim, 0.6, undefined, 32).map((p) => `${p.i}-${p.j}`);
    expect(fast.sort()).toEqual(naive.sort());
    expect(naive.length).toBeGreaterThan(0);
  });

  it('selfSimilarPairs honours skip()', () => {
    const m = stack([Float32Array.from([1, 0]), Float32Array.from([1, 0]), Float32Array.from([1, 0])], 2);
    expect(selfSimilarPairs(m, 2, 0.9, (i, j) => i === 0 && j === 1).map((p) => [p.i, p.j])).toEqual([
      [0, 2],
      [1, 2],
    ]);
  });

  it('similarities scores a query against every row', () => {
    const m = stack([Float32Array.from([1, 0]), Float32Array.from([0, 1])], 2);
    expect(Array.from(similarities(m, 2, Float32Array.from([1, 0])))).toEqual([1, 0]);
  });
});
