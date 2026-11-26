/** buildIndex + compact binary (de)serialisation of the multi-level vector index. */
import type { Article, KnowledgeBase } from './types.ts';
import type { Embedder } from './embed.ts';
import type { Level } from './models.ts';
import { ALL_LEVELS } from './models.ts';
import { chunkText, cleanText, extractFacts } from './text.ts';
import { normalize } from './vector.ts';

/**
 * Row-major matrices: title/body have one row per article, chunks one row per chunk (owner in chunkOwner),
 * facts one row per number-bearing sentence (owner in factOwner; texts = factsOf(article) in order).
 */
export interface Index {
  model: string;
  dim: number;
  articles: Article[];
  title: Float32Array;
  body: Float32Array;
  chunks: Float32Array;
  chunkOwner: Int32Array;
  /** optional fourth level (absent in indexes built with `levels` that exclude it) */
  facts?: Float32Array;
  factOwner?: Int32Array;
}

export interface BuildOptions {
  chunkSize?: number;
  chunkOverlap?: number;
  levels?: Level[];
}

export type BuildProgress = { stage: string; done: number; total: number };

/** Cleaned title / body / chunks / facts for one article — what actually gets embedded. */
export function articleTexts(
  a: Article,
  chunkSize = 400,
  chunkOverlap = 50,
): { title: string; body: string; chunks: string[]; facts: string[] } {
  const title = cleanText(a.title);
  const body = cleanText(a.body);
  return { title, body, chunks: chunkText(body, chunkSize, chunkOverlap), facts: extractFacts(body) };
}

/** Fact sentences of an article, in index order (deterministic — the index stores only their vectors). */
export function factsOf(a: Article): string[] {
  return extractFacts(cleanText(a.body));
}

/** Text embedded for a fact: the sentence with its article title as context. */
export function factInput(title: string, fact: string): string {
  return title ? `${title}: ${fact}` : fact;
}

async function embedNonEmpty(
  embedder: Embedder,
  texts: string[],
  dim: number,
  stage: string,
  onProgress?: (p: BuildProgress) => void,
): Promise<Float32Array> {
  const m = new Float32Array(texts.length * dim);
  const idx: number[] = [];
  texts.forEach((t, i) => {
    if (t.trim()) idx.push(i);
  });
  onProgress?.({ stage, done: 0, total: texts.length });
  if (idx.length) {
    const skipped = texts.length - idx.length;
    const vecs = await embedder.embed(
      idx.map((i) => texts[i]),
      (done) => onProgress?.({ stage, done: done + skipped, total: texts.length }),
    );
    idx.forEach((i, r) => {
      m.set(vecs[r].subarray(0, dim), i * dim);
      normalize(m, i * dim, dim);
    });
  }
  onProgress?.({ stage, done: texts.length, total: texts.length });
  return m;
}

/**
 * Embed every article at three levels (like the 2025 Python version): title, whole body, body chunks.
 * Empty texts get a zero vector (cosine 0 with everything). Single-chunk bodies reuse the body vector.
 */
export async function buildIndex(
  kb: KnowledgeBase,
  embedder: Embedder,
  opts: BuildOptions = {},
  onProgress?: (p: BuildProgress) => void,
): Promise<Index> {
  const levels = new Set(opts.levels ?? ALL_LEVELS);
  const dim = embedder.dim;
  const articles = kb.articles;
  onProgress?.({ stage: 'clean', done: 0, total: articles.length });
  const texts = articles.map((a) => articleTexts(a, opts.chunkSize ?? 400, opts.chunkOverlap ?? 50));
  onProgress?.({ stage: 'clean', done: articles.length, total: articles.length });

  const title = levels.has('title') ? await embedNonEmpty(embedder, texts.map((t) => t.title), dim, 'title', onProgress) : new Float32Array(0);
  const body = levels.has('body') ? await embedNonEmpty(embedder, texts.map((t) => t.body), dim, 'body', onProgress) : new Float32Array(0);

  let chunks: Float32Array = new Float32Array(0);
  let chunkOwner: Int32Array = new Int32Array(0);
  if (levels.has('chunks')) {
    const owners: number[] = [];
    const chunkTexts: string[] = [];
    const reuse: boolean[] = [];
    texts.forEach((t, i) => {
      for (const c of t.chunks) {
        owners.push(i);
        // a single chunk equal to the body has the same vector as the body
        const same = levels.has('body') && t.chunks.length === 1 && c === t.body;
        reuse.push(same);
        chunkTexts.push(same ? '' : c);
      }
    });
    chunks = await embedNonEmpty(embedder, chunkTexts, dim, 'chunks', onProgress);
    reuse.forEach((r, k) => {
      if (r) chunks.set(body.subarray(owners[k] * dim, (owners[k] + 1) * dim), k * dim);
    });
    chunkOwner = Int32Array.from(owners);
  }

  const index: Index = { model: embedder.id, dim, articles, title, body, chunks, chunkOwner };
  if (levels.has('facts')) {
    const owners: number[] = [];
    const inputs: string[] = [];
    texts.forEach((t, i) => {
      for (const f of t.facts) {
        owners.push(i);
        inputs.push(factInput(t.title, f));
      }
    });
    index.facts = await embedNonEmpty(embedder, inputs, dim, 'facts', onProgress);
    index.factOwner = Int32Array.from(owners);
  }
  return index;
}

// ------------------------------------------------------------------ serialisation
//
// Layout (little-endian):
//   u32 magic "HLX1" | u32 headerBytes | header JSON (utf-8, padded to 4) |
//   per matrix (title, body, chunks, facts): float32 scale per row, then int8 row data (padded to 4) |
//   int32 chunkOwner | int32 factOwner
// int8 with a per-row scale keeps cosine error ≈ 1e-3 at 1/4 of float32 size.

const MAGIC = 0x31584c48; // "HLX1"

interface Header {
  v: 1;
  model: string;
  dim: number;
  ids: string[];
  rows: { title: number; body: number; chunks: number; facts?: number };
}

const pad4 = (n: number) => (n + 3) & ~3;

function quantize(m: Float32Array, dim: number): { scales: Float32Array; q: Int8Array } {
  const rows = dim ? m.length / dim : 0;
  const scales = new Float32Array(rows);
  const q = new Int8Array(m.length);
  for (let r = 0; r < rows; r++) {
    let max = 0;
    for (let k = 0; k < dim; k++) max = Math.max(max, Math.abs(m[r * dim + k]));
    const s = max / 127;
    scales[r] = s;
    if (s > 0) for (let k = 0; k < dim; k++) q[r * dim + k] = Math.round(m[r * dim + k] / s);
  }
  return { scales, q };
}

function dequantize(scales: Float32Array, q: Int8Array, dim: number): Float32Array {
  const m = new Float32Array(q.length);
  for (let r = 0; r < scales.length; r++) {
    for (let k = 0; k < dim; k++) m[r * dim + k] = q[r * dim + k] * scales[r];
    normalize(m, r * dim, dim);
  }
  return m;
}

export function serializeIndex(index: Index): ArrayBuffer {
  const { dim } = index;
  const header: Header = {
    v: 1,
    model: index.model,
    dim,
    ids: index.articles.map((a) => a.id),
    rows: {
      title: dim ? index.title.length / dim : 0,
      body: dim ? index.body.length / dim : 0,
      chunks: dim ? index.chunks.length / dim : 0,
      facts: dim && index.facts ? index.facts.length / dim : 0,
    },
  };
  const headerBytes = new TextEncoder().encode(JSON.stringify(header));
  const factOwner = index.factOwner ?? new Int32Array(0);
  const mats = [index.title, index.body, index.chunks, index.facts ?? new Float32Array(0)].map((m) => quantize(m, dim));
  let size = 8 + pad4(headerBytes.length);
  for (const { scales, q } of mats) size += scales.byteLength + pad4(q.byteLength);
  size += index.chunkOwner.byteLength + factOwner.byteLength;

  const buf = new ArrayBuffer(size);
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, headerBytes.length, true);
  u8.set(headerBytes, 8);
  let off = 8 + pad4(headerBytes.length);
  for (const { scales, q } of mats) {
    for (let i = 0; i < scales.length; i++) view.setFloat32(off + i * 4, scales[i], true);
    off += scales.byteLength;
    u8.set(new Uint8Array(q.buffer, q.byteOffset, q.byteLength), off);
    off += pad4(q.byteLength);
  }
  for (let i = 0; i < index.chunkOwner.length; i++) view.setInt32(off + i * 4, index.chunkOwner[i], true);
  off += index.chunkOwner.byteLength;
  for (let i = 0; i < factOwner.length; i++) view.setInt32(off + i * 4, factOwner[i], true);
  return buf;
}

/**
 * Restore an index. `articles` must contain every id the index was built with (extra ones are ignored);
 * the returned index lists them in the stored order.
 */
export function deserializeIndex(buf: ArrayBuffer, articles: Article[]): Index {
  const view = new DataView(buf);
  if (view.byteLength < 8 || view.getUint32(0, true) !== MAGIC) throw new Error('Not a Helplint index file');
  const hLen = view.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hLen))) as Header;
  if (header.v !== 1) throw new Error(`Unsupported index version ${String(header.v)}`);
  const { dim } = header;
  const byId = new Map(articles.map((a) => [a.id, a]));
  const ordered = header.ids.map((id) => {
    const a = byId.get(id);
    if (!a) throw new Error(`Index refers to article "${id}" which is not in the knowledge base`);
    return a;
  });

  let off = 8 + pad4(hLen);
  const read = (rows: number): Float32Array => {
    const scales = new Float32Array(rows);
    for (let i = 0; i < rows; i++) scales[i] = view.getFloat32(off + i * 4, true);
    off += rows * 4;
    const q = new Int8Array(buf.slice(off, off + rows * dim));
    off += pad4(rows * dim);
    return dequantize(scales, q, dim);
  };
  const title = read(header.rows.title);
  const body = read(header.rows.body);
  const chunks = read(header.rows.chunks);
  const nFacts = header.rows.facts ?? 0;
  const facts = read(nFacts);
  const readOwners = (n: number) => {
    const o = new Int32Array(n);
    for (let i = 0; i < n; i++) o[i] = view.getInt32(off + i * 4, true);
    off += n * 4;
    return o;
  };
  const chunkOwner = readOwners(header.rows.chunks);
  const index: Index = { model: header.model, dim, articles: ordered, title, body, chunks, chunkOwner };
  if (header.rows.facts !== undefined) {
    index.facts = facts;
    index.factOwner = readOwners(nFacts);
  }
  return index;
}
