/** Dense-vector helpers on row-major Float32Array matrices. */

export function dot(a: Float32Array, ai: number, b: Float32Array, bi: number, dim: number): number {
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let k = 0;
  const end4 = dim - (dim % 4);
  for (; k < end4; k += 4) {
    s0 += a[ai + k] * b[bi + k];
    s1 += a[ai + k + 1] * b[bi + k + 1];
    s2 += a[ai + k + 2] * b[bi + k + 2];
    s3 += a[ai + k + 3] * b[bi + k + 3];
  }
  for (; k < dim; k++) s0 += a[ai + k] * b[bi + k];
  return s0 + s1 + s2 + s3;
}

/** Cosine similarity of two vectors (does not assume normalisation). */
export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let d = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    d += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na === 0 || nb === 0 ? 0 : d / Math.sqrt(na * nb);
}

/** L2-normalise in place; zero vectors stay zero. */
export function normalize(v: Float32Array, offset = 0, dim = v.length - offset): Float32Array {
  let n = 0;
  for (let k = 0; k < dim; k++) n += v[offset + k] * v[offset + k];
  if (n > 0) {
    const inv = 1 / Math.sqrt(n);
    for (let k = 0; k < dim; k++) v[offset + k] *= inv;
  }
  return v;
}

/** Stack vectors into one row-major matrix. */
export function stack(rows: Float32Array[], dim: number): Float32Array {
  const m = new Float32Array(rows.length * dim);
  rows.forEach((r, i) => m.set(r.subarray(0, dim), i * dim));
  return m;
}

export function rowCount(m: Float32Array, dim: number): number {
  return dim > 0 ? Math.floor(m.length / dim) : 0;
}

/**
 * All pairs (i < j) of rows of `m` whose dot product is ≥ `threshold`.
 * Rows are expected to be L2-normalised (dot = cosine). Blocked loops for cache locality.
 * `skip(i, j)` can exclude pairs cheaply (e.g. chunks of the same article).
 */
export function selfSimilarPairs(
  m: Float32Array,
  dim: number,
  threshold: number,
  skip?: (i: number, j: number) => boolean,
  block = 64,
): { i: number; j: number; sim: number }[] {
  const n = rowCount(m, dim);
  const out: { i: number; j: number; sim: number }[] = [];
  for (let ib = 0; ib < n; ib += block) {
    const iEnd = Math.min(n, ib + block);
    for (let jb = ib; jb < n; jb += block) {
      const jEnd = Math.min(n, jb + block);
      for (let i = ib; i < iEnd; i++) {
        const ai = i * dim;
        for (let j = jb === ib ? i + 1 : jb; j < jEnd; j++) {
          if (skip && skip(i, j)) continue;
          const s = dot(m, ai, m, j * dim, dim);
          if (s >= threshold) out.push({ i, j, sim: s });
        }
      }
    }
  }
  return out;
}

/** Similarity of a query vector to every row of `m`. */
export function similarities(m: Float32Array, dim: number, q: Float32Array): Float32Array {
  const n = rowCount(m, dim);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = dot(m, i * dim, q, 0, dim);
  return out;
}

/** Indices of the k largest values (descending). */
export function topK(values: ArrayLike<number>, k: number): number[] {
  const idx: number[] = [];
  for (let i = 0; i < values.length; i++) {
    if (idx.length < k) {
      idx.push(i);
      if (idx.length === k) idx.sort((a, b) => values[b] - values[a]);
    } else if (values[i] > values[idx[k - 1]]) {
      let p = k - 1;
      while (p > 0 && values[idx[p - 1]] < values[i]) {
        idx[p] = idx[p - 1];
        p--;
      }
      idx[p] = i;
    }
  }
  if (idx.length < k) idx.sort((a, b) => values[b] - values[a]);
  return idx;
}
