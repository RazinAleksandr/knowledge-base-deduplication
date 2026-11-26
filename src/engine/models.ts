/**
 * Embedding models the engine knows about, with thresholds calibrated on the demo
 * help center (see docs/EVAL.md and scripts/eval.mjs). Unknown model ids still work —
 * they fall back to FALLBACK_TUNING.
 */

/**
 * Index levels: article title, whole body, ~400-char body chunks, and "facts" — single sentences
 * that contain a number (limits, prices, durations, versions), embedded with the article title as context.
 */
export type Level = 'title' | 'body' | 'chunks' | 'facts';
export const ALL_LEVELS: Level[] = ['title', 'body', 'chunks', 'facts'];

export interface ModelTuning {
  /** findPairs: per-level cosine thresholds for a candidate pair (facts: only sentence pairs whose numbers differ) */
  thresholds: Record<Level, number>;
  /** levels findPairs searches by default (title similarity is a poor signal on real help centers) */
  pairLevels: Level[];
  /** heuristicVerdict: call it a duplicate without an LLM when body/chunk cosine ≥ this … */
  duplicateSimilarity: number;
  /** … or when word-shingle Jaccard ≥ this (near-copy) */
  nearCopyLexical: number;
  /** heuristicVerdict: 'conflict' when a number-mismatch sentence pair has cosine ≥ this (omit to disable) */
  conflictFacts?: number;
  /** checkDraft: `match: true` when the best cosine ≥ this */
  draftMatch: number;
}

export interface ModelInfo extends ModelTuning {
  id: string;
  label: string;
  dim: number;
  /** pooling the model was trained with */
  pooling: 'mean' | 'cls';
  /** prefix added to every input text (e5 models expect "query: " for symmetric similarity) */
  prefix: string;
  multilingual: boolean;
  /** approximate q8 download (ONNX weights + tokenizer), MB */
  downloadMB: number;
}

export const MODELS: Record<string, ModelInfo> = {
  'Xenova/multilingual-e5-small': {
    id: 'Xenova/multilingual-e5-small',
    label: 'multilingual-e5-small (100+ languages)',
    dim: 384,
    pooling: 'mean',
    prefix: 'query: ',
    multilingual: true,
    downloadMB: 135,
    thresholds: { title: 0.95, body: 0.925, chunks: 0.925, facts: 0.885 },
    pairLevels: ['body', 'chunks', 'facts'],
    duplicateSimilarity: 0.955,
    nearCopyLexical: 0.5,
    conflictFacts: 0.91,
    draftMatch: 0.94,
  },
  'Xenova/bge-small-en-v1.5': {
    id: 'Xenova/bge-small-en-v1.5',
    label: 'bge-small-en-v1.5 (English)',
    dim: 384,
    pooling: 'cls',
    prefix: '',
    multilingual: false,
    downloadMB: 35,
    thresholds: { title: 0.9, body: 0.86, chunks: 0.86, facts: 0.72 },
    pairLevels: ['body', 'chunks', 'facts'],
    duplicateSimilarity: 0.91,
    nearCopyLexical: 0.5,
    conflictFacts: 0.83,
    draftMatch: 0.93,
  },
  'Xenova/all-MiniLM-L6-v2': {
    id: 'Xenova/all-MiniLM-L6-v2',
    label: 'all-MiniLM-L6-v2 (English, smallest)',
    dim: 384,
    pooling: 'mean',
    prefix: '',
    multilingual: false,
    downloadMB: 24,
    thresholds: { title: 0.85, body: 0.71, chunks: 0.71, facts: 0.6 },
    pairLevels: ['body', 'chunks', 'facts'],
    duplicateSimilarity: 0.83,
    nearCopyLexical: 0.5,
    conflictFacts: 0.725,
    draftMatch: 0.77,
  },
};

export const DEFAULT_MODEL = 'Xenova/multilingual-e5-small';

export const FALLBACK_TUNING: ModelTuning = {
  thresholds: { title: 0.85, body: 0.8, chunks: 0.8, facts: 0.8 },
  pairLevels: ['body', 'chunks', 'facts'],
  duplicateSimilarity: 0.92,
  nearCopyLexical: 0.5,
  draftMatch: 0.85,
};

/** Calibrated tuning for a model; no model → the default model's; unknown model → FALLBACK_TUNING. */
export function getTuning(model?: string): ModelTuning {
  if (!model) return MODELS[DEFAULT_MODEL];
  return MODELS[model] ?? FALLBACK_TUNING;
}
