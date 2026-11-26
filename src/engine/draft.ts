/** checkDraft — "is this new article already in the knowledge base?" */
import type { Pair } from './types.ts';
import type { Index } from './build.ts';
import type { Embedder } from './embed.ts';
import { getTuning } from './models.ts';
import { chunkText, cleanText } from './text.ts';
import { dot, normalize, rowCount } from './vector.ts';

export interface DraftMatch {
  id: string;
  /** ranking score: best cosine across levels (same definition as Pair.similarity) */
  similarity: number;
  /** best cosine per level (all levels that exist in the index, not only those above a threshold) */
  levels: Pair['levels'];
  /** similarity ≥ the calibrated draft threshold of the index model → likely already covered */
  match: boolean;
}

export interface CheckDraftOptions {
  /** number of matches to return, default 5 */
  topK?: number;
  /** override the calibrated `match` threshold */
  threshold?: number;
  chunkSize?: number;
}

/**
 * Embed a draft (title, body, body chunks) and rank existing articles by similarity.
 * Returns the top-K articles, best first.
 */
export async function checkDraft(
  index: Index,
  embedder: Embedder,
  draft: { title: string; body: string },
  opts: CheckDraftOptions = {},
): Promise<DraftMatch[]> {
  if (embedder.id !== index.model) {
    throw new Error(`Draft must be embedded with the index model (${index.model}), got ${embedder.id}`);
  }
  const title = cleanText(draft.title);
  const body = cleanText(draft.body);
  const chunks = chunkText(body, opts.chunkSize ?? 400, 50);
  const texts = [title, body, ...chunks];
  const nonEmpty = texts.map((t, i) => (t ? i : -1)).filter((i) => i >= 0);
  const vecs = nonEmpty.length ? await embedder.embed(nonEmpty.map((i) => texts[i])) : [];
  const { dim } = index;
  const byPos: (Float32Array | null)[] = texts.map(() => null);
  nonEmpty.forEach((i, r) => (byPos[i] = normalize(Float32Array.from(vecs[r].subarray(0, dim)))));
  return rankDraft(index, byPos[0], byPos[1], byPos.slice(2).filter((v): v is Float32Array => v !== null), opts);
}

/** Ranking part of checkDraft, on precomputed (normalised) draft vectors. Exported for evaluation. */
export function rankDraft(
  index: Index,
  titleVec: Float32Array | null,
  bodyVec: Float32Array | null,
  chunkVecs: Float32Array[],
  opts: CheckDraftOptions = {},
): DraftMatch[] {
  const { dim } = index;
  const n = index.articles.length;
  const tuning = getTuning(index.model);
  const threshold = opts.threshold ?? tuning.draftMatch;
  const title = new Float32Array(n).fill(NaN);
  const body = new Float32Array(n).fill(NaN);
  const chunk = new Float32Array(n).fill(NaN);
  const hasRow = (m: Float32Array) => rowCount(m, dim) === n;

  if (titleVec && hasRow(index.title)) for (let i = 0; i < n; i++) title[i] = dot(index.title, i * dim, titleVec, 0, dim);
  if (bodyVec && hasRow(index.body)) for (let i = 0; i < n; i++) body[i] = dot(index.body, i * dim, bodyVec, 0, dim);
  const queries = chunkVecs.length ? chunkVecs : bodyVec ? [bodyVec] : [];
  const nc = rowCount(index.chunks, dim);
  for (let c = 0; c < nc; c++) {
    const owner = index.chunkOwner[c];
    for (const q of queries) {
      const s = dot(index.chunks, c * dim, q, 0, dim);
      if (!(chunk[owner] >= s)) chunk[owner] = s;
    }
  }

  const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
  const all: DraftMatch[] = [];
  for (let i = 0; i < n; i++) {
    const levels: Pair['levels'] = {};
    if (!Number.isNaN(title[i])) levels.title = r4(title[i]);
    if (!Number.isNaN(body[i])) levels.body = r4(body[i]);
    if (!Number.isNaN(chunk[i])) levels.chunk = r4(chunk[i]);
    const vals = Object.values(levels) as number[];
    if (!vals.length) continue;
    const similarity = Math.max(...vals);
    all.push({ id: index.articles[i].id, similarity, levels, match: similarity >= threshold });
  }
  all.sort((a, b) => b.similarity - a.similarity);
  return all.slice(0, opts.topK ?? 5);
}
