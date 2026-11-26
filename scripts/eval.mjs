#!/usr/bin/env node
/**
 * Evaluate the Helplint engine against the ground truth of the demo help center and write docs/EVAL.md.
 *
 *   node scripts/eval.mjs                       # all three models; LLM verdicts from public/demo/verdicts.json
 *   node scripts/eval.mjs --models Xenova/all-MiniLM-L6-v2 --out /tmp/eval.md
 *   node scripts/eval.mjs --data data/demo/helpcenter.json --verdicts public/demo/verdicts.json
 *
 * Embeddings run locally (transformers.js, models cached in .cache/models), indexes are cached in .cache/eval.
 * No LLM calls here — LLM verdicts come from scripts/precompute-demo.mjs.
 * stdout: a JSON summary incl. recommended per-model tuning; stderr: progress.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ALL_LEVELS,
  DEFAULT_MODEL,
  MODELS,
  buildIndex,
  chunkText,
  cleanText,
  createEmbedder,
  deserializeIndex,
  findPairs,
  getTuning,
  heuristicVerdict,
  normalize,
  pairKey,
  prf,
  rankDraft,
  serializeIndex,
  truthSets,
} from '../src/engine/index.ts';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : def;
};
const DATA = path.resolve(ROOT, arg('data', 'data/demo/helpcenter.json'));
const OUT = path.resolve(ROOT, arg('out', 'docs/EVAL.md'));
const VERDICTS = path.resolve(ROOT, arg('verdicts', 'public/demo/verdicts.json'));
const MODEL_IDS = arg('models', Object.keys(MODELS).join(',')).split(',');
const CACHE = path.join(ROOT, '.cache');
const CHUNK = 400;
const INDEX_VERSION = 'v2-facts';

const ds = JSON.parse(readFileSync(DATA, 'utf8'));
const articles = ds.articles;
const byId = new Map(articles.map((a) => [a.id, a]));
const title = (id) => byId.get(id)?.title ?? id;
const truth = truthSets(ds.truth);
const nPairsTotal = (articles.length * (articles.length - 1)) / 2;
const BUDGET = articles.length; // candidate budget for the LLM stage: about one judged pair per article

/** Expected label per pair — a contradiction outranks duplication (conflicts inside duplicate groups are conflicts). */
const label = new Map();
for (const k of truth.related) label.set(k, 'related');
for (const k of truth.duplicate) label.set(k, 'duplicate');
for (const k of truth.conflict) label.set(k, 'conflict');
const keysWith = (l) => new Set([...label].filter(([, v]) => v === l).map(([k]) => k));
const DUP = keysWith('duplicate');
const CONF = truth.conflict;
const PURE_CONF = new Set([...CONF].filter((k) => !truth.duplicate.has(k)));
const ATTN = new Set([...truth.duplicate, ...CONF]); // everything an editor must look at

const f2 = (x) => (Number.isFinite(x) ? x.toFixed(2) : '–');
const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : '–');
const pct = (x) => (Number.isFinite(x) ? `${Math.round(x * 100)}%` : '–');
const log = (...m) => console.error('[eval]', ...m);

function dirSizeMB(dir) {
  if (!existsSync(dir)) return NaN;
  let total = 0;
  const walk = (d) => {
    for (const f of readdirSync(d)) {
      const p = path.join(d, f);
      const s = statSync(p);
      if (s.isDirectory()) walk(p);
      else total += s.size;
    }
  };
  walk(dir);
  return total / 1e6;
}

/**
 * Load time and throughput in a fresh Node process (nothing warm): load the model from the local cache,
 * then embed all chunks + titles of the dataset once.
 */
function measureSpeed(model) {
  const sample = articles.flatMap((a) => chunkText(cleanText(a.body), CHUNK, 50)).concat(articles.map((a) => cleanText(a.title)));
  const engine = pathToFileURL(path.join(ROOT, 'src/engine/index.ts')).href;
  const code = `
    const m = await import(${JSON.stringify(engine)});
    const texts = JSON.parse(process.env.HL_SAMPLE);
    const t0 = performance.now();
    const e = await m.createEmbedder({ model: ${JSON.stringify(model)} });
    const t1 = performance.now();
    await e.embed(texts);
    const t2 = performance.now();
    console.log(JSON.stringify({ loadMs: t1 - t0, embedMs: t2 - t1, n: texts.length }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: ROOT,
    env: { ...process.env, HL_SAMPLE: JSON.stringify(sample) },
    encoding: 'utf8',
    maxBuffer: 1 << 24,
  });
  try {
    return JSON.parse(r.stdout.trim().split('\n').pop());
  } catch {
    log(`speed measurement failed for ${model}: ${r.stderr.slice(0, 300)}`);
    return { loadMs: NaN, embedMs: NaN, n: 0 };
  }
}

/** ROC-AUC: probability that a random positive scores above a random negative. */
function auc(pos, neg) {
  if (!pos.length || !neg.length) return NaN;
  let wins = 0;
  for (const p of pos) for (const n of neg) wins += p > n ? 1 : p === n ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

const grid = (lo, hi, step) => {
  const out = [];
  for (let t = lo; t <= hi + 1e-9; t += step) out.push(Math.round(t * 1000) / 1000);
  return out;
};

const S = {
  title: (p) => p.levels.title ?? -1,
  body: (p) => p.levels.body ?? -1,
  chunk: (p) => p.levels.chunk ?? -1,
  content: (p) => Math.max(p.levels.body ?? -1, p.levels.chunk ?? -1),
  all: (p) => Math.max(p.levels.title ?? -1, p.levels.body ?? -1, p.levels.chunk ?? -1),
  fact: (p) => p.facts?.[0]?.similarity ?? -1,
};

async function loadIndex(model, emb) {
  const key = createHash('sha1').update(model + JSON.stringify(articles) + CHUNK + INDEX_VERSION).digest('hex').slice(0, 10);
  const file = path.join(CACHE, 'eval', `${model.replace(/\W+/g, '_')}-${key}.bin`);
  if (existsSync(file)) {
    const b = readFileSync(file);
    return deserializeIndex(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), articles);
  }
  const raw = await buildIndex({ name: ds.company, source: 'demo', articles }, emb, { chunkSize: CHUNK });
  const buf = serializeIndex(raw);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(buf));
  return deserializeIndex(buf, articles); // evaluate exactly what the browser would load
}

/** Smallest candidate set (content ≥ tc OR numbers-differ sentence ≥ tf) for the best recall within `budget`. */
function optimiseCandidates(rows, budget) {
  const tcs = grid(0.5, 0.99, 0.005);
  const tfs = [...grid(0.5, 0.99, 0.005), Infinity];
  let best = null;
  for (const tc of tcs) {
    for (const tf of tfs) {
      let n = 0;
      let hit = 0;
      for (const r of rows) {
        if (r.content >= tc || r.fact >= tf) {
          n++;
          if (r.attn) hit++;
        }
      }
      if (n > budget) continue;
      const recall = hit / ATTN.size;
      if (!best || recall > best.recall + 1e-9 || (Math.abs(recall - best.recall) < 1e-9 && n < best.n)) best = { tc, tf, n, recall };
    }
  }
  return best;
}

async function evalModel(model) {
  log(`model ${model}`);
  const speed = measureSpeed(model);
  const emb = await createEmbedder({ model });
  const sizeMB = dirSizeMB(path.join(CACHE, 'models', model));
  const index = await loadIndex(model, emb);

  // every pair with every level's cosine (+ the best numbers-differ sentence pair)
  const all = findPairs(index, { threshold: -2, topK: 1e9, levels: ALL_LEVELS });
  const rows = all.map((p) => {
    const k = pairKey(p.a, p.b);
    return { k, p, content: S.content(p), fact: S.fact(p), attn: ATTN.has(k), label: label.get(k) };
  });
  const isDup = (r) => truth.duplicate.has(r.k);
  const isRel = (r) => truth.related.has(r.k);
  const aucs = {};
  for (const [name, f] of Object.entries(S)) {
    aucs[name] = {
      dupVsAll: auc(rows.filter(isDup).map((r) => f(r.p)), rows.filter((r) => !isDup(r)).map((r) => f(r.p))),
      dupVsHard: auc(rows.filter(isDup).map((r) => f(r.p)), rows.filter(isRel).map((r) => f(r.p))),
      pureConfVsAll: auc(rows.filter((r) => PURE_CONF.has(r.k)).map((r) => f(r.p)), rows.filter((r) => !r.attn).map((r) => f(r.p))),
    };
  }

  // embeddings only, duplicates: one threshold on max(body, chunk)
  const sweep = grid(0.5, 0.99, 0.01).map((t) => {
    const pred = new Set(rows.filter((r) => r.content >= t).map((r) => r.k));
    const hard = [...truth.related].filter((k) => pred.has(k)).length;
    return { t, n: pred.size, hard, ...prf(pred, truth.duplicate) };
  });
  const bestF1 = sweep.reduce((a, b) => (b.f1 > a.f1 + 1e-9 ? b : a));

  // candidate stage
  const atBudget = optimiseCandidates(rows, BUDGET);
  const at2Budget = optimiseCandidates(rows, 2 * BUDGET);
  const contentOnly = (() => {
    const sorted = [...rows].sort((a, b) => b.content - a.content);
    let hit = 0;
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i].attn) hit++;
      if (hit === ATTN.size) return { n: i + 1, t: sorted[i].content };
    }
    return { n: NaN, t: NaN };
  })();

  // drafts
  const drafts = [];
  for (const d of ds.drafts ?? []) {
    const t = cleanText(d.title);
    const b = cleanText(d.body);
    const ch = chunkText(b, CHUNK, 50);
    const vecs = await emb.embed([t, b, ...ch].map((x) => x || ' '));
    const norm = vecs.map((v) => normalize(Float32Array.from(v)));
    const ranked = rankDraft(index, norm[0], norm[1], norm.slice(2), { topK: 3, threshold: 2 });
    drafts.push({ d, top: ranked[0] });
  }
  const withExp = drafts.filter((x) => x.d.expected.length);
  const fresh = drafts.filter((x) => !x.d.expected.length);
  const top1 = withExp.filter((x) => x.d.expected.includes(x.top.id)).length;
  let bestDraft = { acc: -1 };
  for (const t of grid(0.5, 0.99, 0.01)) {
    const hits = withExp.filter((x) => x.d.expected.includes(x.top.id) && x.top.similarity >= t).length;
    const quiet = fresh.filter((x) => x.top.similarity < t).length;
    const acc = (hits + quiet) / Math.max(1, drafts.length);
    if (acc > bestDraft.acc + 1e-9) bestDraft = { t, acc, hits, quiet };
  }

  // heuristic calibration on the budget candidates: duplicate threshold (content) and conflict threshold (facts)
  const cand = rows.filter((r) => r.content >= atBudget.tc || r.fact >= atBudget.tf);
  let bestDupSim = { f1: -1 };
  for (const t of grid(0.5, 0.99, 0.005)) {
    const pred = new Set(cand.filter((r) => r.content >= t).map((r) => r.k));
    const m = prf(pred, truth.duplicate);
    if (m.f1 > bestDupSim.f1 + 1e-9) bestDupSim = { t, ...m };
  }
  let bestConfFacts = { f1: -1 };
  for (const t of grid(0.5, 0.99, 0.005)) {
    const pred = new Set(cand.filter((r) => r.fact >= t).map((r) => r.k));
    const m = prf(pred, CONF);
    if (m.f1 > bestConfFacts.f1 + 1e-9) bestConfFacts = { t, ...m };
  }

  emb.dispose?.();
  return { model, info: MODELS[model], speed, sizeMB, index, rows, aucs, sweep, bestF1, atBudget, at2Budget, contentOnly, drafts, withExp, fresh, top1, bestDraft, bestDupSim, bestConfFacts };
}

// ------------------------------------------------------------------ run
const results = [];
for (const m of MODEL_IDS) results.push(await evalModel(m));
const main = results.find((r) => r.model === DEFAULT_MODEL) ?? results[0];
const tuning = getTuning(main.model);

// default pipeline with the calibrated tuning of the default model
const candidates = findPairs(main.index);
const candKeys = new Set(candidates.map((p) => pairKey(p.a, p.b)));
const candRecall = prf(candKeys, ATTN);
const heurVerdicts = new Map(candidates.map((p) => [pairKey(p.a, p.b), heuristicVerdict(p, { model: main.model })]));

/** Metrics for a map pairKey → predicted kind (pairs not in the map = not flagged). */
function score(kindOf) {
  const predDup = new Set([...kindOf].filter(([, k]) => k === 'duplicate').map(([k]) => k));
  const predConf = new Set([...kindOf].filter(([, k]) => k === 'conflict').map(([k]) => k));
  const predAttn = new Set([...predDup, ...predConf]);
  // strict duplicate metric: positives = pairs labelled duplicate; a 'duplicate' verdict on a pair labelled
  // conflict is a missed conflict (reported there), not a duplicate false positive
  const dupPred = new Set([...predDup].filter((k) => label.get(k) !== 'conflict'));
  return {
    dup: prf(dupPred, DUP),
    dupAny: prf(new Set([...predDup, ...[...predConf].filter((k) => truth.duplicate.has(k))]), truth.duplicate), // lenient: duplicate or conflict inside a group
    conflict: prf(predConf, CONF),
    attn: prf(predAttn, ATTN),
    hardAsDup: [...truth.related].filter((k) => predDup.has(k)),
    hardFlagged: [...truth.related].filter((k) => predAttn.has(k)),
    predDup,
    predConf,
  };
}
const heur = score(new Map([...heurVerdicts].map(([k, v]) => [k, v.kind])));

let llm = null;
if (existsSync(VERDICTS)) {
  const v = JSON.parse(readFileSync(VERDICTS, 'utf8'));
  const pairs = Array.isArray(v) ? v : v.pairs;
  const judged = pairs.filter((p) => p.verdict && p.verdict.model !== 'heuristic');
  const kindOf = new Map(judged.map((p) => [pairKey(p.a, p.b), p.verdict.kind]));
  llm = {
    model: v.model ?? judged[0]?.verdict.model,
    embeddingModel: v.embeddingModel,
    candidates: pairs.length,
    judged: judged.length,
    kindOf,
    verdicts: new Map(judged.map((p) => [pairKey(p.a, p.b), p.verdict])),
    candKeys: new Set(pairs.map((p) => pairKey(p.a, p.b))),
    ...score(kindOf),
  };
  if (llm.embeddingModel && llm.embeddingModel !== main.model) log(`warning: verdicts were computed with ${llm.embeddingModel}, default model is ${main.model}`);
}

// ------------------------------------------------------------------ report
const L = [];
const row = (...c) => L.push(`| ${c.join(' | ')} |`);
const esc = (s) => String(s).replace(/\|/g, '\\|');
const pairName = (k) => {
  const [a, b] = k.split('|');
  return `\`${a}\` ${esc(title(a))} ↔ \`${b}\` ${esc(title(b))}`;
};
const about = new Map(ds.truth.conflicts.map((c) => [pairKey(c.a, c.b), c.about]));
const truthNote = (k) => {
  const l = label.get(k);
  if (l === 'conflict') return ` _(truth: conflict — ${esc(about.get(k))})_`;
  if (l === 'duplicate') return ' _(truth: duplicate)_';
  if (l === 'related') return ' _(truth: hard negative — same topic, different question)_';
  return ' _(truth: unrelated)_';
};

L.push('# Helplint — evaluation');
L.push('');
L.push(`_Generated by \`node scripts/eval.mjs\` on ${new Date().toISOString().slice(0, 10)}. Do not edit by hand — rerun the script._`);
L.push('');
L.push(
  `Dataset: **${ds.company}** demo help center (\`${path.relative(ROOT, DATA)}\`) — ${articles.length} articles, ${nPairsTotal} possible pairs. ` +
    `Ground truth: ${ds.truth.duplicates.length} duplicate groups (${truth.duplicate.size} duplicate pairs), ${CONF.size} conflict pairs ` +
    `(${CONF.size - PURE_CONF.size} of them inside a duplicate group, ${PURE_CONF.size} between articles that are otherwise about different things), ` +
    `${truth.related.size} hard negatives (same topic, different question), ${(ds.drafts ?? []).length} drafts ` +
    `(${main.withExp.length} duplicate an existing article, ${main.fresh.length} are new).`,
);
L.push('');
L.push('**Labels.** A contradiction outranks duplication: a pair that is in a duplicate group *and* contradicts itself is labelled **conflict** ' +
  `(that is what an editor must fix first). So the pairs split into ${DUP.size} duplicate, ${CONF.size} conflict, ${truth.related.size} hard-negative and ${nPairsTotal - DUP.size - CONF.size - truth.related.size} unrelated pairs.`);
L.push('');
L.push(
  '> **Caveat.** The dataset is synthetic and small (26 positive pairs), and the thresholds were tuned on the same data they are reported on, ' +
    'so the embedding and heuristic numbers are optimistic. The LLM numbers are less tuned (one prompt, written before seeing the data, no per-pair tweaks). ' +
    'Read this as a sanity check of the pipeline and a relative comparison of models, not a benchmark.',
);
L.push('');

L.push('## 1. Embedding models');
L.push('');
L.push('All three run locally through transformers.js (ONNX, q8). Load and speed are measured in a fresh Node process on this machine with the model already cached: ' +
  'texts/s = all chunks + titles of the demo embedded once (batch 16, CPU). In the browser (WASM in a Web Worker) expect it to be a few times slower.');
L.push('');
row('Model', 'Languages', 'Download', 'Load', 'Texts/s', 'AUC dup vs hard neg. (body/chunk)', 'Best dup F1, embeddings only', `Candidate recall @ ≤${BUDGET} pairs`, 'Pairs needed for 100% recall', 'Draft top-1 / false alarms');
row('---', '---', '---:', '---:', '---:', '---:', '---:', '---:', '---:', '---:');
for (const r of results) {
  row(
    `\`${r.model}\`${r.model === DEFAULT_MODEL ? ' **(default)**' : ''}`,
    r.info?.multilingual ? '100+' : 'English',
    `${r.sizeMB.toFixed(0)} MB`,
    `${(r.speed.loadMs / 1000).toFixed(1)} s`,
    `${Math.round(r.speed.n / (r.speed.embedMs / 1000))}`,
    f3(r.aucs.content.dupVsHard),
    `${f2(r.bestF1.f1)} (P ${f2(r.bestF1.precision)} / R ${f2(r.bestF1.recall)} @ ${f2(r.bestF1.t)})`,
    `${r.atBudget.n} pairs → ${pct(r.atBudget.recall)}`,
    `${r.contentOnly.n} (body/chunk only)`,
    `${r.top1}/${r.withExp.length} · ${r.fresh.length - r.bestDraft.quiet}/${r.fresh.length} @ ${f2(r.bestDraft.t)}`,
  );
}
L.push('');
L.push(`*Candidate recall* = share of the ${ATTN.size} pairs an editor must see (duplicates + conflicts) that reach the LLM, with the best thresholds for body/chunk similarity and for the facts level when at most ${BUDGET} pairs (one per article) may be judged. ` +
  '*Pairs needed for 100% recall* uses body/chunk similarity alone, without the facts level — it shows why the facts level exists.');
L.push('');
L.push('### Which signal separates what (AUC)');
L.push('');
row('Model', 'title: dup vs hard neg.', 'body', 'chunk', 'max(body, chunk)', 'max(title, body, chunk)', 'facts: cross-topic conflicts vs rest');
row('---', '---:', '---:', '---:', '---:', '---:', '---:');
for (const r of results) row(`\`${r.model}\``, f3(r.aucs.title.dupVsHard), f3(r.aucs.body.dupVsHard), f3(r.aucs.chunk.dupVsHard), f3(r.aucs.content.dupVsHard), f3(r.aucs.all.dupVsHard), f3(r.aucs.fact.pureConfVsAll));
L.push('');
L.push('AUC = probability that a random positive pair scores above a random negative one (threshold-free). **Titles are a poor signal** on this help center (≈ 0.5 against hard negatives: related articles have similar titles, rewritten duplicates do not), ' +
  'so the title level is kept in the index (draft check, UI) but is not used for candidates by default. ' +
  `The ${PURE_CONF.size} cross-topic conflicts (one fact stated differently in, e.g., a troubleshooting article and the plan comparison page) are invisible at article level; ` +
  'the **facts** level — sentences that contain a number, embedded with the article title, paired only when their numbers differ — is what finds them.');
L.push('');
L.push('### Embeddings only: duplicates at a few thresholds (max(body, chunk) ≥ t)');
L.push('');
row('Model', 't', 'Flagged', 'Precision', 'Recall', 'F1', 'Hard negatives flagged');
row('---', '---:', '---:', '---:', '---:', '---:', '---:');
for (const r of results) {
  const picks = [r.bestF1.t - 0.02, r.bestF1.t, r.bestF1.t + 0.02].map((x) => Math.round(x * 100) / 100);
  for (const x of r.sweep.filter((x) => picks.includes(x.t))) {
    row(`\`${r.model}\``, f2(x.t) + (x.t === r.bestF1.t ? ' (best)' : ''), x.n, f2(x.precision), f2(x.recall), f2(x.f1), `${x.hard}/${truth.related.size}`);
  }
}
L.push('');
L.push('The 2025 Python version used one threshold (0.8) for OpenAI embeddings. Local models have very different similarity scales — e5 puts almost every same-domain pair above 0.85 — so every threshold here is per model. ' +
  'Even the best single threshold cannot separate duplicates from same-topic articles; that is the LLM\'s job.');
L.push('');

L.push('### Decision');
L.push('');
const e5 = results.find((r) => r.model === 'Xenova/multilingual-e5-small');
const bge = results.find((r) => r.model === 'Xenova/bge-small-en-v1.5');
const mini = results.find((r) => r.model === 'Xenova/all-MiniLM-L6-v2');
if (e5 && bge && mini) {
  const tps = (r) => Math.round(r.speed.n / (r.speed.embedMs / 1000));
  L.push(
    `Default: **\`${DEFAULT_MODEL}\`** — the only multilingual option, and help centers are often not in English. ` +
      `It is not the best model on this English data: bge-small-en-v1.5 reaches ${pct(bge.atBudget.recall)} candidate recall with ${bge.atBudget.n} pairs, e5 only ${pct(e5.atBudget.recall)} within the same budget ` +
      `(its similarity scale is compressed, so it needs a wider net). With e5's calibrated thresholds the net is ${candidates.length} pairs for ${pct(candRecall.recall)} recall — ` +
      `roughly twice the LLM calls, which with Claude Haiku costs cents for a help center of this size. ` +
      `Separation of duplicates from hard negatives is the same (body/chunk AUC ${f3(e5.aucs.content.dupVsHard)} vs ${f3(bge.aucs.content.dupVsHard)} vs ${f3(mini.aucs.content.dupVsHard)} for MiniLM), all three find ${e5.top1}/${e5.withExp.length} draft duplicates. ` +
      `Costs: ${e5.sizeMB.toFixed(0)} MB download vs ${bge.sizeMB.toFixed(0)} MB (bge) / ${mini.sizeMB.toFixed(0)} MB (MiniLM); throughput ${tps(e5)} / ${tps(bge)} / ${tps(mini)} texts/s in this run (Node timings vary ±30% between runs). ` +
      'Recommendation for the UI: e5 by default, bge-small-en-v1.5 as the "English only, smaller download" option.',
  );
}
L.push('');

L.push(`## 2. Default pipeline (\`${main.model}\`)`);
L.push('');
L.push(
  `Candidates (\`findPairs(index)\` defaults): body ≥ ${tuning.thresholds.body}, chunk ≥ ${tuning.thresholds.chunks}, or a pair of similar sentences with different numbers ≥ ${tuning.thresholds.facts} ` +
    `→ **${candidates.length} candidate pairs** (${pct(candidates.length / nPairsTotal)} of all pairs) containing **${candRecall.tp}/${ATTN.size}** of the duplicate + conflict pairs ` +
    `(${[...truth.duplicate].filter((k) => candKeys.has(k)).length}/${truth.duplicate.size} duplicate pairs, ${[...CONF].filter((k) => candKeys.has(k)).length}/${CONF.size} conflicts). Only candidates go to the LLM, so this caps LLM recall.`,
);
L.push('');
row('Method', 'Conflict P', 'Conflict R', 'Duplicate P', 'Duplicate R', 'Duplicate F1', 'Hard negatives called duplicate', 'Hard negatives flagged at all');
row('---', '---:', '---:', '---:', '---:', '---:', '---:', '---:');
{
  const b = main.bestF1;
  row(`Embeddings only, best threshold (${f2(b.t)}) — every flagged pair counts as "duplicate"`, '–', '–', f2(b.precision), f2(b.recall), f2(b.f1), `${b.hard}/${truth.related.size}`, `${b.hard}/${truth.related.size}`);
}
row(
  `Heuristics, no LLM (near-copy Jaccard ≥ ${tuning.nearCopyLexical}, body/chunk ≥ ${tuning.duplicateSimilarity}${tuning.conflictFacts ? `, numbers-differ sentence ≥ ${tuning.conflictFacts} → conflict` : ''})`,
  tuning.conflictFacts ? f2(heur.conflict.precision) : '–',
  tuning.conflictFacts ? f2(heur.conflict.recall) : '–',
  f2(heur.dup.precision),
  f2(heur.dup.recall),
  f2(heur.dup.f1),
  `${heur.hardAsDup.length}/${truth.related.size}`,
  `${heur.hardFlagged.length}/${truth.related.size}`,
);
if (llm) {
  row(
    `**Embeddings + LLM** (\`${llm.model}\`, ${llm.judged} pairs judged)`,
    `**${f2(llm.conflict.precision)}**`,
    `**${f2(llm.conflict.recall)}**`,
    f2(llm.dup.precision),
    f2(llm.dup.recall),
    f2(llm.dup.f1),
    `${llm.hardAsDup.length}/${truth.related.size}`,
    `${llm.hardFlagged.length}/${truth.related.size}`,
  );
} else {
  row('Embeddings + LLM', '–', '–', '–', '–', '–', '–', '_no public/demo/verdicts.json yet — run scripts/precompute-demo.mjs_');
}
L.push('');
L.push(`Duplicate P/R here are strict: positives are the ${DUP.size} pairs labelled duplicate; a "duplicate" verdict on a pair labelled conflict is counted as a missed conflict, not as a duplicate hit. ` +
  (llm ? `Lenient view (a pair inside a duplicate group counts as found when called duplicate *or* conflict): LLM P ${f2(llm.dupAny.precision)} / R ${f2(llm.dupAny.recall)}. ` : '') +
  `"Flagged at all" = called duplicate or conflict. Embedding scores alone cannot tell a conflict from a duplicate, so conflict columns are empty for them.`);
L.push('');

if (llm) {
  L.push(`### LLM confusion matrix (\`${llm.model}\`)`);
  L.push('');
  const cols = ['conflict', 'duplicate', 'related', 'distinct', 'not judged'];
  row('Truth ↓ / verdict →', ...cols, 'total');
  row('---', ...cols.map(() => '---:'), '---:');
  for (const l of ['conflict', 'duplicate', 'related', undefined]) {
    const keys = l ? [...label].filter(([, v]) => v === l).map(([k]) => k) : [...llm.candKeys].filter((k) => !label.has(k));
    const counts = cols.map((c) => keys.filter((k) => (c === 'not judged' ? !llm.kindOf.has(k) : llm.kindOf.get(k) === c)).length);
    row(l ? `${l} (${keys.length})` : 'unrelated (candidates only)', ...counts, keys.length);
  }
  L.push('');
  L.push('"not judged" = the pair never became a candidate (embedding stage miss) or the CLI call failed.');
  L.push('');

  L.push(`### Every LLM error, by id`);
  L.push('');
  const why = (k) => {
    if (!llm.candKeys.has(k)) return 'not a candidate — the embedding stage missed it';
    const v = llm.verdicts.get(k);
    return v ? `judged **${v.kind}** (${f2(v.confidence)}): ${esc(v.reason)}` : 'not judged (CLI error)';
  };
  const list = (head, keys, note = () => '') => {
    L.push(`**${head}** (${keys.length})`);
    L.push('');
    if (!keys.length) L.push('- none');
    for (const k of keys) L.push(`- ${pairName(k)} — ${why(k)}${note(k)}`);
    L.push('');
  };
  list('Missed conflicts', [...CONF].filter((k) => llm.kindOf.get(k) !== 'conflict'), (k) => ` _(truth: ${esc(about.get(k))})_`);
  list('False conflicts', [...llm.predConf].filter((k) => !CONF.has(k)), truthNote);
  list('Missed duplicates', [...DUP].filter((k) => llm.kindOf.get(k) !== 'duplicate'));
  list('False duplicates', [...llm.predDup].filter((k) => label.get(k) !== 'duplicate'), truthNote);
  L.push('**Conflicts found, with the quoted statements**');
  L.push('');
  for (const k of [...CONF].filter((k) => llm.kindOf.get(k) === 'conflict')) {
    const v = llm.verdicts.get(k);
    const q = v.conflicts?.[0];
    L.push(`- ${pairName(k)} — truth: ${esc(about.get(k))}${q ? ` · quoted: “${esc(q.a)}” vs “${esc(q.b)}”` : ''}`);
  }
  L.push('');
}

L.push('### Heuristic errors (no LLM)');
L.push('');
{
  const missDup = [...DUP].filter((k) => !heur.predDup.has(k));
  const fpDup = [...heur.predDup].filter((k) => label.get(k) !== 'duplicate');
  L.push(`**Missed duplicates** (${missDup.length}): ` + (missDup.length ? missDup.map((k) => `\`${k.replace('|', '`/`')}\`${candKeys.has(k) ? '' : ' (not a candidate)'}`).join(', ') : 'none'));
  L.push('');
  L.push(`**False duplicates** (${fpDup.length})`);
  L.push('');
  for (const k of fpDup) L.push(`- ${pairName(k)}${truthNote(k)}`);
  if (!fpDup.length) L.push('- none');
  L.push('');
  if (tuning.conflictFacts) {
    const fpC = [...heur.predConf].filter((k) => !CONF.has(k));
    L.push(`**False conflicts** (${fpC.length})`);
    L.push('');
    for (const k of fpC) L.push(`- ${pairName(k)}${truthNote(k)}`);
    if (!fpC.length) L.push('- none');
    L.push('');
  }
}

L.push('## 3. Draft check');
L.push('');
L.push(`\`checkDraft\` ranks existing articles by the best cosine across title, body and chunks. A draft is flagged as "already covered" when the top match is ≥ the model's \`draftMatch\` (${tuning.draftMatch} for ${main.model}).`);
L.push('');
row('Model', 'Top-1 correct (drafts that duplicate)', 'Best threshold', 'Flagged correctly', 'False alarms on new drafts');
row('---', '---:', '---:', '---:', '---:');
for (const r of results) {
  const b = r.bestDraft;
  row(`\`${r.model}\``, `${r.top1}/${r.withExp.length}`, f2(b.t), `${b.hits}/${r.withExp.length}`, `${r.fresh.length - b.quiet}/${r.fresh.length}`);
}
L.push('');
{
  const t = tuning.draftMatch;
  L.push(`Per draft (${main.model}, threshold ${t}):`);
  L.push('');
  row('Draft', 'Expected', 'Top match', 'Score', 'Result');
  row('---', '---', '---', '---:', '---');
  for (const x of main.drafts) {
    const flagged = x.top.similarity >= t;
    const ok = x.d.expected.length ? flagged && x.d.expected.includes(x.top.id) : !flagged;
    const res = x.d.expected.length
      ? ok
        ? 'found'
        : x.d.expected.includes(x.top.id)
          ? 'right article, below threshold'
          : `wrong article${flagged ? ' (flagged)' : ''}`
      : ok
        ? 'correctly new'
        : 'false alarm';
    row(esc(x.d.title), x.d.expected.map((e) => `\`${e}\``).join(', ') || 'new', `\`${x.top.id}\` ${esc(title(x.top.id))}`, f3(x.top.similarity), ok ? `✅ ${res}` : `❌ ${res}`);
  }
  L.push('');
}

L.push('## How to reproduce');
L.push('');
L.push('```bash');
L.push('node scripts/precompute-demo.mjs   # index + LLM verdicts (local Claude Code CLI, cached in .cache/verdicts) → public/demo/');
L.push('node scripts/eval.mjs              # this file (models are downloaded to .cache/models on first run)');
L.push('```');
L.push('');

mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, L.join('\n'));
log(`wrote ${path.relative(ROOT, OUT)}`);

console.log(
  JSON.stringify(
    {
      models: results.map((r) => ({
        model: r.model,
        sizeMB: +r.sizeMB.toFixed(1),
        loadS: +(r.speed.loadMs / 1000).toFixed(2),
        textsPerS: Math.round(r.speed.n / (r.speed.embedMs / 1000)),
        aucDupVsHard: Object.fromEntries(Object.entries(r.aucs).map(([k, v]) => [k, +v.dupVsHard.toFixed(3)])),
        aucPureConf: Object.fromEntries(Object.entries(r.aucs).map(([k, v]) => [k, +v.pureConfVsAll.toFixed(3)])),
        bestF1: { t: r.bestF1.t, f1: +r.bestF1.f1.toFixed(3), p: +r.bestF1.precision.toFixed(2), r: +r.bestF1.recall.toFixed(2) },
        candidates: { budget: r.atBudget, budget2: r.at2Budget, contentOnly100: r.contentOnly },
        heuristic: { dupSim: r.bestDupSim, conflictFacts: r.bestConfFacts },
        drafts: { top1: `${r.top1}/${r.withExp.length}`, best: r.bestDraft },
      })),
      default: {
        model: main.model,
        candidates: candidates.length,
        candRecall: +candRecall.recall.toFixed(3),
        heuristic: { dup: heur.dup, conflict: heur.conflict, hardAsDup: heur.hardAsDup.length },
        llm: llm && { dup: llm.dup, conflict: llm.conflict, attn: llm.attn, hardAsDup: llm.hardAsDup.length },
      },
    },
    null,
    1,
  ),
);
