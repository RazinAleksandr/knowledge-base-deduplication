/** Pair-level evaluation helpers (used by scripts/eval.mjs and tests). */
import type { GroundTruth } from './types.ts';

/** Order-independent key for a pair of ids. */
export function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

export interface TruthSets {
  duplicate: Set<string>;
  conflict: Set<string>;
  related: Set<string>;
}

/** Expand ground truth into pair-key sets (duplicate groups → all pairs inside each group). */
export function truthSets(truth: GroundTruth): TruthSets {
  const duplicate = new Set<string>();
  for (const g of truth.duplicates) {
    for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) duplicate.add(pairKey(g[i], g[j]));
  }
  const conflict = new Set(truth.conflicts.map((c) => pairKey(c.a, c.b)));
  const related = new Set(truth.related.map(([a, b]) => pairKey(a, b)));
  return { duplicate, conflict, related };
}

export interface PRF {
  tp: number;
  fp: number;
  fn: number;
  precision: number;
  recall: number;
  f1: number;
}

/** Precision / recall / F1 of a predicted set against the true set. Empty prediction → precision 1. */
export function prf(predicted: Set<string>, actual: Set<string>): PRF {
  let tp = 0;
  for (const k of predicted) if (actual.has(k)) tp++;
  const fp = predicted.size - tp;
  const fn = actual.size - tp;
  const precision = predicted.size ? tp / predicted.size : 1;
  const recall = actual.size ? tp / actual.size : 1;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return { tp, fp, fn, precision, recall, f1 };
}
