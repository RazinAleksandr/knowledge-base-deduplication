/**
 * Helplint engine — public API. Browser- and Node-safe.
 * (The Claude Code CLI judge lives in ./judge-cli.ts and is Node-only; it is NOT re-exported here.)
 */
export type { Article, KnowledgeBase, Pair, PairKind, Verdict, GroundTruth, Draft, DemoDataset } from './types.ts';

export { cleanText, chunkText, sentences, extractFacts, numberSignature, words, shingles, jaccard, lexicalSimilarity, decodeEntities } from './text.ts';
export { cosine, dot, normalize, topK, similarities, selfSimilarPairs } from './vector.ts';

export type { Level, ModelInfo, ModelTuning } from './models.ts';
export { MODELS, DEFAULT_MODEL, ALL_LEVELS, getTuning } from './models.ts';

export type { Embedder, CreateEmbedderOptions, Device, EmbedStatus } from './embed.ts';
export { createEmbedder } from './embed.ts';

export type { Index, BuildOptions, BuildProgress } from './build.ts';
export { buildIndex, serializeIndex, deserializeIndex, articleTexts, factsOf } from './build.ts';

export type { FindPairsOptions, HeuristicOptions, CandidatePair, FactEvidence } from './pairs.ts';
export { findPairs, heuristicVerdict, withHeuristicVerdicts, clusters, healthScore, chooseKeep, pairKind } from './pairs.ts';

export type { JudgeProvider, JudgeOptions, CostEstimate } from './judge.ts';
export {
  judgePairs,
  judgePair,
  estimateJudgeCost,
  parseVerdict,
  extractJsonObject,
  buildJudgePrompt,
  JUDGE_SYSTEM_PROMPT,
  VERDICT_SCHEMA,
  DEFAULT_JUDGE_MODEL,
  JUDGE_MODELS,
  JUDGE_PRICES,
  JudgeHttpError,
} from './judge.ts';

export type { DraftMatch, CheckDraftOptions } from './draft.ts';
export { checkDraft, rankDraft } from './draft.ts';

export { projectMap, seededRandom } from './map.ts';

export type { DemoMeta, DemoVerdicts, DemoMap, DemoDrafts, DemoBundle } from './demo.ts';
export { loadDemoBundle } from './demo.ts';

export type { TruthSets, PRF } from './evaluate.ts';
export { pairKey, truthSets, prf } from './evaluate.ts';
