/** `helplint` main: wires argument parsing, sources, the engine and the report together. */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Article, Embedder, EmbedStatus, KnowledgeBase, Pair } from '../src/engine/index.ts';
import {
  DEFAULT_JUDGE_MODEL,
  DEFAULT_MODEL,
  MODELS,
  buildIndex,
  checkDraft,
  cleanText,
  createEmbedder,
  estimateJudgeCost,
  findPairs,
  getTuning,
  healthScore,
  heuristicVerdict,
  jaccard,
  judgePairs,
  shingles,
  withHeuristicVerdicts,
} from '../src/engine/index.ts';
import { ImportError, finish } from '../src/io/import.ts';
import type { CliOptions, LlmProvider } from './args.ts';
import { HELP, UsageError, parseCli } from './args.ts';
import type { Report } from './report.ts';
import { buildCheckReport, buildScanReport, formatForFile, formatReport, shouldFail, summaryLine } from './report.ts';
import { CliError, filterChangedFiles, isMarkdown, loadSource, markdownArticle } from './sources.ts';

const PKG_ROOT = path.resolve(import.meta.dirname, '..');
export const VERSION: string = (JSON.parse(readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8')) as { version: string }).version;

export interface Io {
  cwd: string;
  env: Record<string, string | undefined>;
  stdout(s: string): void;
  stderr: { write(s: string): unknown; isTTY?: boolean };
  stdoutIsTTY?: boolean;
  /** read stdin (for --files-from -) */
  readStdin?(): Promise<string>;
  /** injectable for tests */
  createEmbedder?: typeof createEmbedder;
  fetch?: typeof fetch;
}

export const KEY_VARS: Record<LlmProvider, string> = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY' };

/**
 * Remove API keys from text we print. Providers echo (partly masked) keys in auth errors —
 * OpenAI: "Incorrect API key provided: sk-proj-*****xyz" — so besides the exact keys we blank anything key-shaped.
 */
export function redact(text: string, env: Io['env']): string {
  let out = text;
  for (const v of Object.values(KEY_VARS)) {
    const key = env[v];
    if (key && key.length >= 8) out = out.split(key).join('[redacted]');
  }
  return out.replace(/\bsk-[\w*.-]{4,}/g, '[redacted]'); // Anthropic sk-ant-…, OpenAI sk-… / sk-proj-…
}

// ------------------------------------------------------------------ progress (stderr)

class Progress {
  private pending = false;
  private stream: Io['stderr'];
  readonly tty: boolean;
  constructor(stream: Io['stderr']) {
    this.stream = stream;
    this.tty = !!stream.isTTY;
  }
  /** a permanent line */
  log(msg: string) {
    this.clear();
    this.stream.write(`› ${msg}\n`);
  }
  /** a transient status line (TTY only; elsewhere ignored to keep CI logs short) */
  status(msg: string) {
    if (!this.tty) return;
    this.stream.write(`\r\x1b[K› ${msg}`);
    this.pending = true;
  }
  clear() {
    if (this.pending) this.stream.write('\r\x1b[K');
    this.pending = false;
  }
}

const secs = (t0: number) => `${((Date.now() - t0) / 1000).toFixed(1)}s`;

export function defaultCacheDir(env: Io['env']): string {
  return env.HELPLINT_CACHE_DIR || env.DOUBLECHECK_CACHE_DIR || path.join(PKG_ROOT, '.cache', 'models');
}

async function makeEmbedder(o: CliOptions, io: Io, progress: Progress): Promise<Embedder> {
  const model = o.model ?? DEFAULT_MODEL;
  const t0 = Date.now();
  let quarter = -1;
  const mb = MODELS[model]?.downloadMB;
  const cacheDir = o.cacheDir ? path.resolve(io.cwd, o.cacheDir) : defaultCacheDir(io.env);
  // transformers.js reports "download" progress for cached files too, so decide by looking at the cache
  const cached = existsSync(path.join(cacheDir, ...model.split('/')));
  progress.log(
    cached
      ? `Loading model ${model} from ${cacheDir}`
      : `Downloading model ${model}${mb ? ` (~${mb} MB)` : ''} to ${cacheDir} — first run only`,
  );
  const create = io.createEmbedder ?? createEmbedder;
  const embedder = await create({
    model,
    cacheDir,
    onStatus: (s: EmbedStatus) => {
      if (cached || s.phase !== 'download') return;
      if (s.file || s.progress === undefined) return; // per-file events: only the total is shown
      const q = Math.floor(s.progress / 25) * 25;
      progress.status(`Downloading ${Math.round(s.progress)}%`);
      if (!progress.tty && q !== quarter && q < 100) progress.log(`Downloading ${(quarter = q)}%`);
    },
  });
  progress.log(`Model ${embedder.id} ready (${secs(t0)})`);
  return embedder;
}

async function embedIndex(kb: KnowledgeBase, embedder: Embedder, progress: Progress) {
  const t0 = Date.now();
  let stage = '';
  const index = await buildIndex(kb, embedder, {}, (p) => {
    if (p.stage === 'clean') return;
    progress.status(`Embedding ${p.stage} ${p.done}/${p.total}`);
    if (p.stage !== stage && !progress.tty) progress.log(`Embedding ${p.stage} (${p.total})`);
    stage = p.stage;
  });
  progress.log(`Embedded ${kb.articles.length} articles (${secs(t0)})`);
  return index;
}

/** LLM review. Pairs that still fail after retries keep their heuristic verdict. */
async function review(pairs: Pair[], articles: Article[], o: CliOptions, io: Io, progress: Progress): Promise<{ pairs: Pair[]; failed: number }> {
  const provider = o.llm!;
  const apiKey = io.env[KEY_VARS[provider]];
  if (!apiKey) throw new CliError(`--llm ${provider} needs the ${KEY_VARS[provider]} environment variable`);
  if (!pairs.length) return { pairs, failed: 0 };
  const model = o.llmModel ?? DEFAULT_JUDGE_MODEL[provider];
  const est = estimateJudgeCost(pairs, articles, model);
  progress.log(
    `LLM review of ${pairs.length} pair${pairs.length === 1 ? '' : 's'} with ${model} (≈ ${Math.round((est.inputTokens + est.outputTokens) / 1000)}k tokens${est.priced ? `, ≈ $${est.usd.toFixed(3)}` : ''})`,
  );
  const t0 = Date.now();
  let failed = 0;
  const judged = await judgePairs(pairs, articles, {
    provider,
    apiKey,
    model,
    concurrency: o.concurrency,
    fetch: io.fetch,
    onProgress: (done, total) => progress.status(`Reviewing ${done}/${total}`),
    onError: (p, e) => {
      failed++;
      progress.log(`review failed for ${p.a} / ${p.b}: ${redact(e.message, io.env)} (keeping the heuristic verdict)`);
    },
  });
  progress.log(`Reviewed ${pairs.length - failed}/${pairs.length} pairs (${secs(t0)})`);
  return { pairs: judged, failed };
}

const finished = (kb: KnowledgeBase): KnowledgeBase => {
  try {
    return finish(kb);
  } catch (e) {
    throw e instanceof ImportError ? new CliError(e.message) : e;
  }
};

const judgeName = (o: CliOptions) => (o.llm ? (o.llmModel ?? DEFAULT_JUDGE_MODEL[o.llm]) : 'heuristic');

function notesFor(o: CliOptions, failed: number): string[] {
  const notes: string[] = [];
  if (!o.llm) notes.push('Without --llm, conflicts are only detected when nearly the same sentence states different numbers; an LLM review catches the rest.');
  if (failed) notes.push(`${failed} pair${failed === 1 ? '' : 's'} could not be reviewed by the LLM and kept the heuristic verdict.`);
  return notes;
}

// ------------------------------------------------------------------ scan

export async function runScan(o: CliOptions, io: Io, progress: Progress): Promise<Report> {
  const src = o.inputs[0];
  const { kb: raw } = await loadSource(src, { cwd: io.cwd, max: o.max, onProgress: (m) => progress.status(m) });
  const kb = finished(raw);
  progress.log(`Loaded ${kb.articles.length} articles from ${src}${kb.note && /first/.test(kb.note) ? ` (${kb.note})` : ''}`);
  const embedder = await makeEmbedder(o, io, progress);
  try {
    const index = await embedIndex(kb, embedder, progress);
    let pairs = withHeuristicVerdicts(findPairs(index, o.threshold !== undefined ? { threshold: o.threshold } : {}), {
      model: index.model,
      articles: kb.articles,
    });
    progress.log(`${pairs.length} candidate pair${pairs.length === 1 ? '' : 's'}`);
    let failed = 0;
    if (o.llm) ({ pairs, failed } = await review(pairs, kb.articles, o, io, progress));
    const health = healthScore(kb.articles.length, pairs).score;
    return buildScanReport(kb.articles, pairs, health, {
      version: VERSION,
      source: src,
      name: kb.name,
      embeddingModel: index.model,
      judge: judgeName(o),
      threshold: o.threshold,
      failedReviews: failed,
      notes: notesFor(o, failed),
    });
  } finally {
    embedder.dispose?.();
  }
}

// ------------------------------------------------------------------ check

async function checkedFiles(o: CliOptions, io: Io): Promise<string[]> {
  const explicit = o.inputs.map((f) => {
    const abs = path.resolve(io.cwd, f);
    if (!existsSync(abs) || !statSync(abs).isFile()) throw new CliError(`Not found: ${f}`);
    if (!isMarkdown(f)) throw new CliError(`Only Markdown files (.md, .mdx, .markdown) can be checked: ${f}`);
    return abs;
  });
  let listed: string[] = [];
  if (o.filesFrom !== undefined) {
    const text = o.filesFrom === '-' ? ((await io.readStdin?.()) ?? '') : readFileSync(path.resolve(io.cwd, o.filesFrom), 'utf8');
    // only a folder can "contain" the changed files; with a JSON/CSV/URL base every listed Markdown file counts
    const againstAbs = path.resolve(io.cwd, o.against!);
    const root = existsSync(againstAbs) && statSync(againstAbs).isDirectory() ? againstAbs : undefined;
    listed = filterChangedFiles(text.split(/\r?\n/), { cwd: io.cwd, root });
  }
  return [...new Set([...explicit, ...listed])].sort();
}

const lexicalText = (a: Article) => `${cleanText(a.title)}\n${cleanText(a.body)}`;

/** Put the checked article on side `a` (swapping the verdict's quotes too). */
function checkedFirst(p: Pair, checked: Set<string>): Pair {
  if (checked.has(p.a)) return p;
  const v = p.verdict;
  return {
    ...p,
    a: p.b,
    b: p.a,
    ...(v ? { verdict: { ...v, ...(v.conflicts ? { conflicts: v.conflicts.map((c) => ({ a: c.b, b: c.a })) } : {}) } } : {}),
  };
}

export async function runCheck(o: CliOptions, io: Io, progress: Progress): Promise<Report> {
  const against = o.against!;
  const files = await checkedFiles(o, io);
  const meta = { version: VERSION, source: against, embeddingModel: o.model ?? DEFAULT_MODEL, judge: judgeName(o), threshold: o.threshold };
  if (!files.length) {
    progress.log('No Markdown files to check');
    return buildCheckReport([], 0, [], [], { ...meta, name: against, notes: [] });
  }

  const { kb: baseKb, files: baseFiles } = await loadSource(against, { cwd: io.cwd, max: o.max, onProgress: (m) => progress.status(m) });
  const excluded = new Set(files);
  const baseArticles = baseKb.articles.filter((a) => !excluded.has(baseFiles.get(a.id) ?? ''));
  if (!baseArticles.length) throw new CliError(`Nothing to check against: ${against} has no other articles`);
  const checkedArticles = files.map((f, i) => markdownArticle(f, io.cwd, i));
  const kb = finished({ ...baseKb, articles: [...baseArticles, ...checkedArticles] });
  const checkedIds = new Set(kb.articles.slice(baseArticles.length).map((a) => a.id));
  progress.log(`Checking ${checkedIds.size} article${checkedIds.size === 1 ? '' : 's'} against ${baseArticles.length} in ${against}`);

  const embedder = await makeEmbedder(o, io, progress);
  try {
    // One index over base + checked files: the checked files are compared with the base and with each other,
    // never with themselves.
    const index = await embedIndex(kb, embedder, progress);
    const byId = new Map(kb.articles.map((a) => [a.id, a]));
    const draftThreshold = o.threshold ?? getTuning(index.model).draftMatch;

    // 1. candidate pairs that involve a checked file (multi-level search, incl. number-mismatch evidence)
    const pairs = new Map<string, Pair>();
    const key = (x: string, y: string) => (x < y ? `${x}\n${y}` : `${y}\n${x}`);
    for (const p of findPairs(index, o.threshold !== undefined ? { threshold: o.threshold } : {})) {
      if (checkedIds.has(p.a) || checkedIds.has(p.b)) pairs.set(key(p.a, p.b), p);
    }
    // 2. "is this already covered?" — the calibrated draft check, ranked against everything else
    const closest: { id: string; closest: { id: string; similarity: number; match: boolean }[] }[] = [];
    const covered = new Set<string>();
    for (const id of checkedIds) {
      const a = byId.get(id)!;
      const matches = (await checkDraft(index, embedder, a, { topK: 6, threshold: draftThreshold })).filter((m) => m.id !== id).slice(0, 5);
      closest.push({ id, closest: matches.slice(0, 3).map((m) => ({ id: m.id, similarity: m.similarity, match: m.match })) });
      for (const m of matches) {
        if (!m.match) continue;
        const k = key(id, m.id);
        covered.add(k);
        if (!pairs.has(k)) {
          const b = byId.get(m.id)!;
          pairs.set(k, { a: id, b: m.id, similarity: m.similarity, levels: m.levels, lexical: Math.round(jaccard(shingles(lexicalText(a)), shingles(lexicalText(b))) * 1e4) / 1e4 });
        }
      }
    }

    // 3. verdicts: heuristics (a calibrated draft match counts as "already covered" = duplicate), then the LLM
    let judged: Pair[] = [...pairs.entries()].map(([k, p]) => {
      const v = heuristicVerdict(p, { model: index.model, articles: kb.articles });
      if (v.kind === 'related' && covered.has(k)) {
        return {
          ...p,
          verdict: {
            kind: 'duplicate' as const,
            confidence: Math.round(p.similarity * 100) / 100,
            reason: `Very close in meaning to an existing article (similarity ${p.similarity.toFixed(2)} ≥ ${draftThreshold}): it is probably covered already — consider updating that article instead.`,
            model: 'heuristic',
          },
        };
      }
      return { ...p, verdict: v };
    });
    progress.log(`${judged.length} candidate pair${judged.length === 1 ? '' : 's'}`);
    let failed = 0;
    if (o.llm) ({ pairs: judged, failed } = await review(judged, kb.articles, o, io, progress));

    return buildCheckReport(
      kb.articles,
      baseArticles.length,
      closest,
      judged.filter((p) => p.verdict?.kind !== 'distinct').map((p) => checkedFirst(p, checkedIds)),
      { ...meta, name: baseKb.name, embeddingModel: index.model, failedReviews: failed, notes: notesFor(o, failed) },
    );
  } finally {
    embedder.dispose?.();
  }
}

// ------------------------------------------------------------------ main

function useColor(o: CliOptions, io: Io): boolean {
  if (o.color !== undefined) return o.color;
  if (io.env.FORCE_COLOR && io.env.FORCE_COLOR !== '0') return true;
  return !!io.stdoutIsTTY && !io.env.NO_COLOR && io.env.TERM !== 'dumb';
}

/** Runs the CLI; returns the exit code (0 ok, 1 findings matched --fail-on, 2 error). */
export async function main(argv: string[], io: Io): Promise<number> {
  const progress = new Progress(io.stderr);
  let o: CliOptions;
  try {
    const parsed = parseCli(argv);
    if (parsed.kind === 'version') {
      io.stdout(`${VERSION}\n`);
      return 0;
    }
    if (parsed.kind === 'help') {
      io.stdout(HELP);
      return 0;
    }
    o = parsed.options;
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    io.stderr.write(`helplint: ${e.message}\nRun "helplint --help" for usage.\n`);
    return 2;
  }

  try {
    // fail before minutes of embedding, not after
    if (o.llm && !io.env[KEY_VARS[o.llm]]) throw new CliError(`--llm ${o.llm} needs the ${KEY_VARS[o.llm]} environment variable`);
    if (o.failOn === 'conflict' && !o.llm) progress.log('note: --fail-on conflict without --llm only catches number mismatches between near-identical sentences');
    const report = o.command === 'scan' ? await runScan(o, io, progress) : await runCheck(o, io, progress);
    progress.clear();
    if (o.out.length) {
      for (const file of o.out) {
        const abs = path.resolve(io.cwd, file);
        mkdirSync(path.dirname(abs), { recursive: true });
        writeFileSync(abs, formatReport(report, formatForFile(file, o.format), { linkBase: o.linkBase }));
      }
      progress.log(`Wrote ${o.out.join(', ')}`);
      progress.log(summaryLine(report));
    } else {
      io.stdout(formatReport(report, o.format, { color: o.format === 'text' && useColor(o, io), linkBase: o.linkBase }));
    }
    const fail = shouldFail(report, o.failOn);
    if (fail) progress.log(`Failing: findings match --fail-on ${o.failOn}`);
    return fail ? 1 : 0;
  } catch (e) {
    progress.clear();
    const err = e as Error;
    const known = err instanceof CliError || err instanceof ImportError || err.name === 'JudgeHttpError';
    io.stderr.write(`helplint: ${known ? '' : 'error: '}${redact(err.message, io.env)}\n`);
    if (!known && io.env.HELPLINT_DEBUG) io.stderr.write(`${redact(String(err.stack), io.env)}\n`);
    return 2;
  }
}
