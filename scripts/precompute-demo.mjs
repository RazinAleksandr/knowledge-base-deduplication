#!/usr/bin/env node
/**
 * Precompute everything the static demo needs, so it opens instantly (no model download, no LLM call):
 *   public/demo/index.bin     multi-level vector index (int8)
 *   public/demo/meta.json     model, dim, thresholds, article ids
 *   public/demo/verdicts.json candidate pairs + LLM verdicts (Claude via the local Claude Code CLI)
 *   public/demo/map.json      2D coordinates (UMAP)
 *   public/demo/drafts.json   checkDraft results for the demo drafts
 *
 *   node scripts/precompute-demo.mjs                 # default model, judge with `claude -p --model haiku`
 *   node scripts/precompute-demo.mjs --no-llm        # heuristic verdicts only (no CLI calls)
 *   node scripts/precompute-demo.mjs --model Xenova/all-MiniLM-L6-v2 --concurrency 4
 *
 * The CLI uses your existing Claude Code login; no API key is read, printed or written.
 * LLM verdicts are cached in .cache/verdicts (keyed by prompt), so reruns only judge new/changed pairs.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_MODEL,
  JUDGE_SYSTEM_PROMPT,
  buildIndex,
  buildJudgePrompt,
  checkDraft,
  createEmbedder,
  deserializeIndex,
  findPairs,
  getTuning,
  heuristicVerdict,
  projectMap,
  serializeIndex,
} from '../src/engine/index.ts';
import { judgePairCli } from '../src/engine/judge-cli.ts';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : def;
};
const flag = (name) => process.argv.includes(`--${name}`);
const DATA = path.resolve(ROOT, arg('data', 'data/demo/helpcenter.json'));
const OUT = path.resolve(ROOT, arg('out', 'public/demo'));
const MODEL = arg('model', DEFAULT_MODEL);
const CLI_MODEL = arg('cli-model', 'haiku');
const RECORD_AS = arg('record-as', 'claude-haiku-5-5');
const CONCURRENCY = Number(arg('concurrency', '6'));
const CHUNK = 400;
const VCACHE = path.join(ROOT, '.cache', 'verdicts');
const log = (...m) => console.error('[precompute]', ...m);

const ds = JSON.parse(readFileSync(DATA, 'utf8'));
const articles = ds.articles;
const byId = new Map(articles.map((a) => [a.id, a]));
const tuning = getTuning(MODEL);
mkdirSync(OUT, { recursive: true });

// 1. index ---------------------------------------------------------------------------------
log(`embedding ${articles.length} articles with ${MODEL}`);
let lastStage = '';
let lastQuarter = -1;
const embedder = await createEmbedder({
  model: MODEL,
  onStatus: (s) => {
    const q = s.phase === 'download' && s.progress !== undefined ? Math.floor(s.progress / 25) * 25 : -1;
    if (q >= 0 && q !== lastQuarter) log(`model download ${(lastQuarter = q)}%`);
  },
});
const raw = await buildIndex({ name: ds.company, source: 'demo', articles }, embedder, { chunkSize: CHUNK }, (p) => {
  if (p.stage !== lastStage) log(`stage ${p.stage} (${p.total})`);
  lastStage = p.stage;
});
const buf = serializeIndex(raw);
writeFileSync(path.join(OUT, 'index.bin'), Buffer.from(buf));
// everything below runs on the deserialised (int8) index — exactly what the browser loads
const index = deserializeIndex(buf, articles);

// 2. candidates + verdicts -------------------------------------------------------------------
// Calibrated per-level thresholds of the model: findPairs(index) in the browser reproduces this list exactly.
const candidates = findPairs(index);
log(`${candidates.length} candidate pairs (thresholds ${JSON.stringify(tuning.thresholds)}, levels ${tuning.pairLevels.join('+')})`);

const promptHash = (p) =>
  createHash('sha1')
    .update(CLI_MODEL + '\n' + JUDGE_SYSTEM_PROMPT + '\n' + buildJudgePrompt(p, byId.get(p.a), byId.get(p.b)))
    .digest('hex');

let judged = candidates.map((p) => ({ ...p }));
let costUsd = 0;
let judgeModel = 'heuristic';
if (flag('no-llm')) {
  judged = judged.map((p) => ({ ...p, verdict: heuristicVerdict(p, { model: MODEL, articles }) }));
} else {
  mkdirSync(VCACHE, { recursive: true });
  judgeModel = RECORD_AS;
  let next = 0;
  let done = 0;
  let cached = 0;
  let failed = 0;
  const worker = async () => {
    while (next < judged.length) {
      const p = judged[next++];
      const file = path.join(VCACHE, `${promptHash(p)}.json`);
      if (existsSync(file)) {
        p.verdict = { ...JSON.parse(readFileSync(file, 'utf8')), model: RECORD_AS };
        cached++;
      } else {
        try {
          const { verdict, call } = await judgePairCli(p, byId.get(p.a), byId.get(p.b), { model: CLI_MODEL, recordAs: RECORD_AS });
          p.verdict = verdict;
          costUsd += call.costUsd;
          if (call.model !== RECORD_AS) log(`note: CLI reported model ${call.model}`);
          writeFileSync(file, JSON.stringify(verdict));
        } catch (e) {
          failed++;
          log(`judge failed for ${p.a}/${p.b}: ${e.message}`);
        }
      }
      done++;
      if (done % 10 === 0 || done === judged.length) log(`judged ${done}/${judged.length} (cached ${cached}, failed ${failed})`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, CONCURRENCY) }, worker));
  // a pair the CLI could not judge falls back to the heuristic so the demo still has a verdict
  for (const p of judged) if (!p.verdict) p.verdict = heuristicVerdict(p, { model: MODEL, articles });
  log(`LLM cost this run ≈ $${costUsd.toFixed(4)} (as reported by the CLI)`);
}
const generatedAt = new Date().toISOString();
writeFileSync(
  path.join(OUT, 'verdicts.json'),
  JSON.stringify({ model: judgeModel, embeddingModel: MODEL, generatedAt, pairs: judged }, null, 1),
);

// 3. map ----------------------------------------------------------------------------------------
const coords = projectMap(index);
writeFileSync(path.join(OUT, 'map.json'), JSON.stringify({ model: MODEL, ids: index.articles.map((a) => a.id), coords }));

// 4. drafts -------------------------------------------------------------------------------------
const results = [];
for (const d of ds.drafts ?? []) results.push({ id: d.id, matches: await checkDraft(index, embedder, d, { topK: 5 }) });
writeFileSync(path.join(OUT, 'drafts.json'), JSON.stringify({ model: MODEL, results }, null, 1));

// 5. meta ---------------------------------------------------------------------------------------
const meta = {
  model: MODEL,
  dim: index.dim,
  threshold: null,
  thresholds: {
    candidate: Math.min(...tuning.pairLevels.map((l) => tuning.thresholds[l])),
    duplicate: tuning.duplicateSimilarity,
    nearCopyLexical: tuning.nearCopyLexical,
    draft: tuning.draftMatch,
    levels: tuning.thresholds,
  },
  tuning: {
    thresholds: tuning.thresholds,
    pairLevels: tuning.pairLevels,
    conflictFacts: tuning.conflictFacts,
    duplicateSimilarity: tuning.duplicateSimilarity,
    nearCopyLexical: tuning.nearCopyLexical,
    draftMatch: tuning.draftMatch,
  },
  chunkSize: CHUNK,
  articleIds: index.articles.map((a) => a.id),
  counts: { articles: articles.length, chunks: index.chunkOwner.length, candidates: candidates.length },
  judgeModel,
  generatedAt,
};
writeFileSync(path.join(OUT, 'meta.json'), JSON.stringify(meta, null, 1));

const kinds = judged.reduce((m, p) => ((m[p.verdict?.kind ?? 'none'] = (m[p.verdict?.kind ?? 'none'] ?? 0) + 1), m), {});
log(`verdicts: ${JSON.stringify(kinds)}`);
log(`wrote ${path.relative(ROOT, OUT)}/{index.bin (${(buf.byteLength / 1024).toFixed(0)} KB), meta.json, verdicts.json, map.json, drafts.json}`);
embedder.dispose?.();
