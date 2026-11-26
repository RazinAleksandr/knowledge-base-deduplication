/**
 * Precomputed demo artifacts in public/demo/ (written by scripts/precompute-demo.mjs) and a loader,
 * so the static demo shows results instantly — no model download, no LLM call.
 */
import type { Article, Pair } from './types.ts';
import type { Index } from './build.ts';
import type { DraftMatch } from './draft.ts';
import type { Level, ModelTuning } from './models.ts';
import { deserializeIndex } from './build.ts';

/** public/demo/meta.json */
export interface DemoMeta {
  model: string;
  dim: number;
  /** null = calibrated per-level thresholds (thresholds.levels): findPairs(index) reproduces verdicts.json */
  threshold: number | null;
  thresholds: {
    /** lowest per-level threshold among the searched levels (for display) */
    candidate: number;
    /** heuristicVerdict: body/chunk cosine for "duplicate" without an LLM */
    duplicate: number;
    nearCopyLexical: number;
    /** checkDraft `match` threshold */
    draft: number;
    /** per-level thresholds of the model (what findPairs(index) uses with no options) */
    levels: Record<Level, number>;
  };
  tuning: ModelTuning;
  chunkSize: number;
  articleIds: string[];
  counts: { articles: number; chunks: number; candidates: number };
  judgeModel: string;
  generatedAt: string;
}

/** public/demo/verdicts.json — every candidate pair with its LLM verdict */
export interface DemoVerdicts {
  /** model that produced the verdicts, e.g. 'claude-haiku-5-5' */
  model: string;
  embeddingModel: string;
  generatedAt: string;
  pairs: Pair[];
}

/** public/demo/map.json — 2D layout; coords[i] belongs to ids[i] (= meta.articleIds order) */
export interface DemoMap {
  model: string;
  ids: string[];
  coords: { x: number; y: number }[];
}

/** public/demo/drafts.json — checkDraft results for the demo drafts */
export interface DemoDrafts {
  model: string;
  results: { id: string; matches: DraftMatch[] }[];
}

export interface DemoBundle {
  meta: DemoMeta;
  index: Index;
  pairs: Pair[];
  map: DemoMap['coords'];
  drafts: DemoDrafts['results'];
}

/**
 * Load everything from `<baseUrl>/demo/` (baseUrl = import.meta.env.BASE_URL in the app).
 * `articles` are the demo help-center articles (data/demo/helpcenter.json).
 */
export async function loadDemoBundle(baseUrl: string, articles: Article[], f: typeof fetch = fetch): Promise<DemoBundle> {
  const base = baseUrl.replace(/\/?$/, '/') + 'demo/';
  const get = async (name: string) => {
    const res = await f(base + name);
    if (!res.ok) throw new Error(`Failed to load ${base + name}: HTTP ${res.status}`);
    return res;
  };
  const [meta, buf, verdicts, map, drafts] = await Promise.all([
    get('meta.json').then((r) => r.json() as Promise<DemoMeta>),
    get('index.bin').then((r) => r.arrayBuffer()),
    get('verdicts.json').then((r) => r.json() as Promise<DemoVerdicts>),
    get('map.json').then((r) => r.json() as Promise<DemoMap>),
    get('drafts.json')
      .then((r) => r.json() as Promise<DemoDrafts>)
      .catch(() => ({ model: '', results: [] }) as DemoDrafts),
  ]);
  return { meta, index: deserializeIndex(buf, articles), pairs: verdicts.pairs, map: map.coords, drafts: drafts.results };
}
