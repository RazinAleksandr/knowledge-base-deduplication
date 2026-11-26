/** One knowledge-base article. `body` may be HTML, Markdown or plain text; the engine cleans it. */
export interface Article {
  id: string;
  title: string;
  body: string;
  category?: string;
  folder?: string;
  url?: string;
  /** ISO date */
  updatedAt?: string;
  locale?: string;
}

export interface KnowledgeBase {
  name: string;
  articles: Article[];
  /** where it came from: 'demo' | 'file' | 'zendesk' | ... */
  source: string;
  note?: string;
}

/** What an LLM (or the heuristics) decided about a pair of articles. */
export type PairKind = 'duplicate' | 'conflict' | 'related' | 'distinct';

export interface Verdict {
  kind: PairKind;
  /** 0..1 */
  confidence: number;
  /** one or two sentences, user-facing */
  reason: string;
  /** conflict: the contradicting statements, quoted from each article */
  conflicts?: { a: string; b: string }[];
  /** duplicate: which article to keep as the canonical one */
  keep?: string;
  /** model that produced it, e.g. 'claude-haiku-5-5', or 'heuristic' */
  model: string;
}

/** A candidate pair found by similarity search. a < b (by id order in the KB). */
export interface Pair {
  a: string;
  b: string;
  /** best cosine similarity across levels */
  similarity: number;
  /** cosine per level that matched */
  levels: { title?: number; body?: number; chunk?: number };
  /** lexical overlap (e.g. Jaccard of word shingles), 0..1 — near-identical copies score high */
  lexical: number;
  verdict?: Verdict;
}

/** Ground truth for the demo help center (used for evaluation and tests). */
export interface GroundTruth {
  /** groups of article ids that say the same thing (any two in a group are duplicates) */
  duplicates: string[][];
  /** pairs that answer the same question differently */
  conflicts: { a: string; b: string; about: string }[];
  /** hard negatives: same topic, different question — must NOT be flagged as duplicates */
  related: [string, string][];
}

export interface Draft {
  id: string;
  title: string;
  body: string;
  /** ids of existing articles this draft duplicates (empty = genuinely new) */
  expected: string[];
}

export interface DemoDataset {
  company: string;
  description: string;
  articles: Article[];
  truth: GroundTruth;
  drafts: Draft[];
}
