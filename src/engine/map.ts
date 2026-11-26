/** projectMap — deterministic 2D layout of articles (UMAP on body vectors). */
import { UMAP } from 'umap-js';
import type { Index } from './build.ts';
import { rowCount } from './vector.ts';

/** mulberry32 — small seeded PRNG so the layout is identical on every run. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const cosineDistance = (x: number[], y: number[]) => {
  let d = 0;
  let nx = 0;
  let ny = 0;
  for (let i = 0; i < x.length; i++) {
    d += x[i] * y[i];
    nx += x[i] * x[i];
    ny += y[i] * y[i];
  }
  return nx === 0 || ny === 0 ? 1 : 1 - d / Math.sqrt(nx * ny);
};

/**
 * 2D coordinates (0..1 on both axes) for every article, in index order.
 * UMAP (cosine distance, seeded) on body vectors; falls back to title vectors when the body level is missing.
 */
export function projectMap(index: Index, opts: { seed?: number; nNeighbors?: number; minDist?: number } = {}): { x: number; y: number }[] {
  const n = index.articles.length;
  const { dim } = index;
  if (n === 0) return [];
  if (n === 1) return [{ x: 0.5, y: 0.5 }];
  const m = rowCount(index.body, dim) === n ? index.body : index.title;
  const data: number[][] = [];
  for (let i = 0; i < n; i++) {
    const row = Array.from(m.subarray(i * dim, (i + 1) * dim));
    // zero rows (empty article) would break cosine; nudge them
    if (!row.some((v) => v !== 0)) row[i % dim] = 1e-3;
    data.push(row);
  }

  let pts: number[][];
  if (n < 4) {
    pts = data.map((_, i) => [Math.cos((2 * Math.PI * i) / n), Math.sin((2 * Math.PI * i) / n)]);
  } else {
    const umap = new UMAP({
      nComponents: 2,
      nNeighbors: Math.max(2, Math.min(opts.nNeighbors ?? 12, n - 1)),
      minDist: opts.minDist ?? 0.15,
      distanceFn: cosineDistance,
      random: seededRandom(opts.seed ?? 42),
    });
    pts = umap.fit(data);
  }

  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const sx = x1 - x0 || 1;
  const sy = y1 - y0 || 1;
  const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
  return pts.map((p) => ({ x: r4((p[0] - x0) / sx), y: r4((p[1] - y0) / sy) }));
}
