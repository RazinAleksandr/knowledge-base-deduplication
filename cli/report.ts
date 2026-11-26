/** Report model for `helplint scan` / `helplint check` and its text, Markdown and JSON renderings. Pure. */
import type { Article, Pair, PairKind } from '../src/engine/index.ts';
import { chooseKeep, clusters } from '../src/engine/index.ts';
import type { FailOn, Format } from './args.ts';

export interface ArticleRef {
  id: string;
  title: string;
  url?: string;
}

export interface Finding {
  kind: PairKind;
  a: ArticleRef;
  b: ArticleRef;
  similarity: number;
  /** word-shingle overlap 0..1 */
  lexical: number;
  confidence: number;
  reason: string;
  /** who decided: 'heuristic' or the LLM model id */
  model: string;
  /** conflict: contradicting statements, quoted from a and b */
  quotes?: { a: string; b: string }[];
  /** duplicate: suggested article to keep */
  keep?: string;
}

export interface DuplicateGroup {
  keep: ArticleRef;
  others: { article: ArticleRef; similarity: number; lexical: number }[];
  reason: string;
  model: string;
  similarity: number;
}

export interface CheckedArticle {
  article: ArticleRef;
  /** closest other articles (best first), whether or not they are findings */
  closest: { article: ArticleRef; similarity: number; match: boolean }[];
}

export interface Report {
  tool: 'helplint';
  version: string;
  command: 'scan' | 'check';
  generatedAt: string;
  /** what was scanned / checked against, as given on the command line */
  source: string;
  name: string;
  /** articles in the knowledge base (check: the base, without the checked files) */
  articles: number;
  embeddingModel: string;
  /** 'heuristic' or the LLM model id */
  judge: string;
  /** the threshold given with --threshold, or 'calibrated' */
  threshold: number | 'calibrated';
  counts: { conflicts: number; duplicates: number; duplicateGroups: number; related: number; checked?: number; failedReviews?: number };
  /** scan only: 0..100 (100 = no duplicates, no conflicts) */
  health?: number;
  conflicts: Finding[];
  /** duplicate pairs */
  duplicates: Finding[];
  /** scan only: duplicate pairs merged into groups with a suggested article to keep */
  groups: DuplicateGroup[];
  /** informational: same topic, different question */
  related: Finding[];
  /** check only */
  checked?: CheckedArticle[];
  notes: string[];
}

export interface ReportMeta {
  version: string;
  source: string;
  name: string;
  embeddingModel: string;
  judge: string;
  threshold?: number;
  failedReviews?: number;
  notes?: string[];
  now?: Date;
}

// ------------------------------------------------------------------ building

export const refOf = (a: Article | undefined, id: string): ArticleRef =>
  a ? { id: a.id, title: a.title, ...(a.url ? { url: a.url } : {}) } : { id, title: id };

export function toFinding(p: Pair, byId: Map<string, Article>): Finding {
  const v = p.verdict;
  return {
    kind: v?.kind ?? 'related',
    a: refOf(byId.get(p.a), p.a),
    b: refOf(byId.get(p.b), p.b),
    similarity: p.similarity,
    lexical: p.lexical,
    confidence: v?.confidence ?? 0,
    reason: v?.reason ?? '',
    model: v?.model ?? 'heuristic',
    ...(v?.conflicts?.length ? { quotes: v.conflicts } : {}),
    ...(v?.keep ? { keep: v.keep } : {}),
  };
}

const bySimilarity = (x: { similarity: number }, y: { similarity: number }) => y.similarity - x.similarity;

/** Duplicate pairs → groups (union-find). Keep = the most suggested article, else the newest / longest. */
export function duplicateGroups(pairs: Pair[], byId: Map<string, Article>): DuplicateGroup[] {
  const dup = pairs.filter((p) => p.verdict?.kind === 'duplicate');
  return clusters(dup, ['duplicate'])
    .map((ids) => {
      const inGroup = dup.filter((p) => ids.includes(p.a));
      const votes = new Map<string, number>();
      for (const p of inGroup) if (p.verdict?.keep && ids.includes(p.verdict.keep)) votes.set(p.verdict.keep, (votes.get(p.verdict.keep) ?? 0) + 1);
      const voted = [...votes.entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
      const keep =
        voted ??
        ids.reduce((best, id) => {
          const a = byId.get(best);
          const b = byId.get(id);
          return a && b ? chooseKeep(a, b) : best;
        });
      const others = ids
        .filter((id) => id !== keep)
        .map((id) => {
          const direct = inGroup.find((p) => (p.a === id && p.b === keep) || (p.b === id && p.a === keep));
          const best = direct ?? inGroup.filter((p) => p.a === id || p.b === id).sort(bySimilarity)[0];
          return { article: refOf(byId.get(id), id), similarity: best?.similarity ?? 0, lexical: best?.lexical ?? 0 };
        })
        .sort(bySimilarity);
      const top = [...inGroup].sort((x, y) => Number(y.verdict?.model !== 'heuristic') - Number(x.verdict?.model !== 'heuristic') || y.similarity - x.similarity)[0];
      return {
        keep: refOf(byId.get(keep), keep),
        others,
        reason: top?.verdict?.reason ?? '',
        model: top?.verdict?.model ?? 'heuristic',
        similarity: Math.max(0, ...inGroup.map((p) => p.similarity)),
      };
    })
    .sort(bySimilarity);
}

function base(command: Report['command'], articles: number, meta: ReportMeta) {
  return {
    tool: 'helplint' as const,
    version: meta.version,
    command,
    generatedAt: (meta.now ?? new Date()).toISOString(),
    source: meta.source,
    name: meta.name,
    articles,
    embeddingModel: meta.embeddingModel,
    judge: meta.judge,
    threshold: meta.threshold ?? ('calibrated' as const),
  };
}

const ofKind = (fs: Finding[], k: PairKind) => fs.filter((f) => f.kind === k).sort(bySimilarity);

/** `pairs` must carry verdicts (heuristic or LLM). */
export function buildScanReport(articles: Article[], pairs: Pair[], health: number, meta: ReportMeta): Report {
  const byId = new Map(articles.map((a) => [a.id, a]));
  const findings = pairs.map((p) => toFinding(p, byId));
  const groups = duplicateGroups(pairs, byId);
  const conflicts = ofKind(findings, 'conflict');
  const duplicates = ofKind(findings, 'duplicate');
  const related = ofKind(findings, 'related');
  return {
    ...base('scan', articles.length, meta),
    counts: {
      conflicts: conflicts.length,
      duplicates: duplicates.length,
      duplicateGroups: groups.length,
      related: related.length,
      ...(meta.failedReviews ? { failedReviews: meta.failedReviews } : {}),
    },
    health,
    conflicts,
    duplicates,
    groups,
    related,
    notes: meta.notes ?? [],
  };
}

/**
 * `pairs` (with verdicts) must have the checked article as `a`. `baseCount` = articles in the knowledge base
 * without the checked files.
 */
export function buildCheckReport(
  allArticles: Article[],
  baseCount: number,
  checked: { id: string; closest: { id: string; similarity: number; match: boolean }[] }[],
  pairs: Pair[],
  meta: ReportMeta,
): Report {
  const byId = new Map(allArticles.map((a) => [a.id, a]));
  const findings = pairs.map((p) => toFinding(p, byId));
  const conflicts = ofKind(findings, 'conflict');
  const duplicates = ofKind(findings, 'duplicate');
  const related = ofKind(findings, 'related');
  return {
    ...base('check', baseCount, meta),
    counts: {
      conflicts: conflicts.length,
      duplicates: duplicates.length,
      duplicateGroups: 0,
      related: related.length,
      checked: checked.length,
      ...(meta.failedReviews ? { failedReviews: meta.failedReviews } : {}),
    },
    conflicts,
    duplicates,
    groups: [],
    related,
    checked: checked.map((c) => ({
      article: refOf(byId.get(c.id), c.id),
      closest: c.closest.map((m) => ({ article: refOf(byId.get(m.id), m.id), similarity: m.similarity, match: m.match })),
    })),
    notes: meta.notes ?? [],
  };
}

/** Should the process exit with 1? */
export function shouldFail(r: Report, failOn: FailOn): boolean {
  const c = r.counts.conflicts > 0;
  const d = r.counts.duplicates > 0;
  return failOn === 'conflict' ? c : failOn === 'duplicate' ? d : failOn === 'any' ? c || d : false;
}

/** One line for logs / stderr. */
export function summaryLine(r: Report): string {
  const parts = [`${r.counts.conflicts} conflict${r.counts.conflicts === 1 ? '' : 's'}`];
  if (r.command === 'scan') {
    parts.push(`${r.counts.duplicateGroups} duplicate group${r.counts.duplicateGroups === 1 ? '' : 's'} (${r.counts.duplicates} pairs)`);
    parts.push(`health ${r.health}/100`);
  } else {
    parts.push(`${r.counts.duplicates} duplicate${r.counts.duplicates === 1 ? '' : 's'}`);
    parts.push(`${r.counts.checked} article${r.counts.checked === 1 ? '' : 's'} checked`);
  }
  return parts.join(' · ');
}

// ------------------------------------------------------------------ rendering helpers

const f2 = (x: number) => x.toFixed(2);
const pct = (x: number) => `${Math.round(x * 100)}%`;
const clip = (s: string, n = 220) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t;
};
const judgeLabel = (r: Report) => (r.judge === 'heuristic' ? 'heuristic (no LLM)' : `LLM ${r.judge}`);
/** Quote pairs shown per finding in text / Markdown (JSON has all of them). */
const MAX_QUOTES = 2;
const quotesOf = (f: Finding) => (f.quotes ?? []).slice(0, MAX_QUOTES);
/** Heuristic reasons repeat the quotes inline; drop them when the quotes are printed on their own lines. */
function reasonOf(f: Finding): string {
  if (f.model !== 'heuristic' || !f.quotes?.length) return f.reason;
  const i = f.reason.indexOf('“');
  return i > 0 ? f.reason.slice(0, i).replace(/[\s:(]+$/, '') + '.' : f.reason;
}

/** Findings of a check report that involve `id`, with the other article as `other`. */
function findingsFor(r: Report, id: string) {
  return [...r.conflicts, ...r.duplicates, ...r.related]
    .filter((f) => f.a.id === id || f.b.id === id)
    .map((f) => ({ f, other: f.a.id === id ? f.b : f.a, mine: f.a.id === id }));
}

// ------------------------------------------------------------------ text

type Paint = (s: string) => string;
function palette(color: boolean) {
  const c = (code: string): Paint => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  return { bold: c('1'), dim: c('2'), red: c('31'), yellow: c('33'), green: c('32'), cyan: c('36') };
}

export function formatText(r: Report, opts: { color?: boolean } = {}): string {
  const p = palette(!!opts.color);
  const L: string[] = [];
  const art = (a: ArticleRef) => `${p.cyan(a.id)}  ${a.title === a.id ? '' : a.title}`.trimEnd();
  const quote = (label: string, q: string) => `${p.dim(label)} ${p.dim('“')}${clip(q, 200)}${p.dim('”')}`;

  if (r.command === 'scan') {
    L.push(p.bold(`Helplint scan · ${r.name} (${r.articles} articles)`));
    L.push(p.dim(`source ${r.source} · embeddings ${r.embeddingModel} · verdicts ${judgeLabel(r)} · threshold ${r.threshold}`));
    L.push('');
    L.push(`${p.bold(p.red('CONFLICTS'))}  ${r.counts.conflicts}`);
    if (!r.conflicts.length) {
      L.push(p.dim(r.judge === 'heuristic' ? '  none found by heuristics (they only catch differing numbers) — run with --llm anthropic|openai for a full review' : '  none found'));
    }
    r.conflicts.forEach((f, i) => {
      L.push(`  ${i + 1}. ${art(f.a)}`);
      L.push(`     ${art(f.b)}  ${p.dim(`similarity ${f2(f.similarity)}`)}`);
      for (const q of quotesOf(f)) {
        L.push(`     ${quote('A:', q.a)}`);
        L.push(`     ${quote('B:', q.b)}`);
      }
      if (f.reason) L.push(`     ${p.dim('why')} ${reasonOf(f)}`);
    });
    L.push('');
    L.push(`${p.bold(p.yellow('DUPLICATES'))}  ${r.counts.duplicateGroups} group${r.counts.duplicateGroups === 1 ? '' : 's'} · ${r.counts.duplicates} pair${r.counts.duplicates === 1 ? '' : 's'}`);
    if (!r.groups.length) L.push(p.dim('  none found'));
    r.groups.forEach((g, i) => {
      L.push(`  ${i + 1}. ${p.green('keep ')} ${art(g.keep)}`);
      for (const o of g.others) {
        L.push(`     ${p.yellow('merge')} ${art(o.article)}  ${p.dim(`similarity ${f2(o.similarity)} · ${pct(o.lexical)} same wording`)}`);
      }
      if (g.reason) L.push(`     ${p.dim('why')}   ${g.reason}`);
    });
    L.push('');
    L.push(
      `${p.bold('RELATED')}  ${r.counts.related} pair${r.counts.related === 1 ? '' : 's'} ${p.dim('(same topic, different question — not counted; listed in --format json)')}`,
    );
    L.push('');
    L.push(`${p.bold('HEALTH')}  ${p.bold(`${r.health}/100`)} ${p.dim(`· ${r.articles} articles · ${r.counts.duplicateGroups} duplicate groups · ${r.counts.conflicts} conflicts`)}`);
  } else {
    const checked = r.checked ?? [];
    L.push(p.bold(`Helplint check · ${checked.length} article${checked.length === 1 ? '' : 's'} against ${r.articles} in ${r.source}`));
    L.push(p.dim(`embeddings ${r.embeddingModel} · verdicts ${judgeLabel(r)} · threshold ${r.threshold}`));
    L.push('');
    if (!checked.length) L.push(p.dim('Nothing to check: no Markdown files among the given paths.'));
    let flagged = 0;
    for (const c of checked) {
      const fs = findingsFor(r, c.article.id);
      const bad = fs.filter((x) => x.f.kind !== 'related');
      const rel = fs.filter((x) => x.f.kind === 'related');
      if (bad.length) flagged++;
      L.push(`${bad.length ? p.red('✗') : p.green('✓')} ${p.bold(c.article.id)}${c.article.title !== c.article.id ? `  ${c.article.title}` : ''}`);
      for (const { f, other, mine } of bad) {
        const tag = f.kind === 'conflict' ? p.red('CONFLICT ') : p.yellow('DUPLICATE');
        L.push(`    ${tag} ${art(other)}  ${p.dim(`similarity ${f2(f.similarity)} · ${pct(f.lexical)} same wording`)}`);
        for (const q of quotesOf(f)) {
          L.push(`              ${quote('this: ', mine ? q.a : q.b)}`);
          L.push(`              ${quote('other:', mine ? q.b : q.a)}`);
        }
        if (f.reason) L.push(`              ${p.dim(reasonOf(f))}`);
      }
      for (const { f, other } of rel) L.push(p.dim(`    related   ${other.id}  ${other.title === other.id ? '' : clip(other.title, 70)}  ${f2(f.similarity)}`));
      if (!fs.length) {
        const top = c.closest[0];
        L.push(p.dim(`    no overlap${top ? ` · closest ${top.article.id} “${clip(top.article.title, 60)}” ${f2(top.similarity)}` : ''}`));
      }
    }
    L.push('');
    L.push(
      `${p.bold('RESULT')}  ${flagged} of ${checked.length} article${checked.length === 1 ? '' : 's'} overlap existing ones · ${r.counts.conflicts} conflict${r.counts.conflicts === 1 ? '' : 's'} · ${r.counts.duplicates} duplicate${r.counts.duplicates === 1 ? '' : 's'}`,
    );
  }
  for (const n of r.notes) L.push(p.dim(`note: ${n}`));
  return L.join('\n') + '\n';
}

// ------------------------------------------------------------------ Markdown

const MD_LIMIT = 50;
const esc = (s: string) => s.replace(/([\\`*_[\]<>|])/g, '\\$1').replace(/\s+/g, ' ').trim();

export function formatMarkdown(r: Report, opts: { linkBase?: string } = {}): string {
  const href = (a: ArticleRef): string | undefined => {
    if (!a.url) return undefined;
    if (/^https?:\/\//i.test(a.url)) return a.url;
    if (!opts.linkBase || a.url.startsWith('/')) return undefined;
    return opts.linkBase.replace(/\/+$/, '') + '/' + a.url.split('/').map(encodeURIComponent).join('/');
  };
  const art = (a: ArticleRef) => {
    const h = href(a);
    const title = a.title && a.title !== a.id ? `**${h ? `[${esc(a.title)}](${h})` : esc(a.title)}** (\`${a.id}\`)` : h ? `[\`${a.id}\`](${h})` : `\`${a.id}\``;
    return title;
  };
  const q = (s: string) => `“${esc(clip(s, 300))}”`;
  const more = (n: number) => (n > MD_LIMIT ? [`… and ${n - MD_LIMIT} more (see the JSON report).`, ''] : []);
  const L: string[] = [];
  const meta = `<sub>Embeddings \`${r.embeddingModel}\` · verdicts: ${r.judge === 'heuristic' ? 'heuristic (no LLM)' : `\`${r.judge}\``} · threshold ${r.threshold} · Helplint ${r.version}</sub>`;

  if (r.command === 'scan') {
    L.push(`## Helplint: ${esc(r.name)}`, '');
    L.push(
      `**Health ${r.health}/100** · ${r.articles} articles · **${r.counts.conflicts}** conflict${r.counts.conflicts === 1 ? '' : 's'} · **${r.counts.duplicateGroups}** duplicate group${r.counts.duplicateGroups === 1 ? '' : 's'} (${r.counts.duplicates} pairs) · ${r.counts.related} related pairs (not counted)`,
      '',
    );
    L.push(`### Conflicts (${r.counts.conflicts})`, '');
    if (!r.conflicts.length) {
      L.push(r.judge === 'heuristic' ? '_None found by heuristics (they only catch differing numbers). Run with an LLM for a full review._' : '_None found._', '');
    }
    r.conflicts.slice(0, MD_LIMIT).forEach((f, i) => {
      L.push(`${i + 1}. ${art(f.a)} ↔ ${art(f.b)} · similarity ${f2(f.similarity)}`);
      for (const x of quotesOf(f)) L.push(`   > A: ${q(x.a)}<br>`, `   > B: ${q(x.b)}`, '');
      if (f.reason) L.push(`   ${esc(reasonOf(f))}`);
      L.push('');
    });
    L.push(...more(r.conflicts.length));
    L.push(`### Duplicates (${r.counts.duplicateGroups} groups)`, '');
    if (!r.groups.length) L.push('_None found._', '');
    r.groups.slice(0, MD_LIMIT).forEach((g, i) => {
      L.push(`${i + 1}. Keep ${art(g.keep)} — merge or redirect: ${g.others.map((o) => `${art(o.article)} (${f2(o.similarity)})`).join(', ')}`);
      if (g.reason) L.push(`   <br><sub>${esc(g.reason)}</sub>`);
    });
    if (r.groups.length) L.push('');
    L.push(...more(r.groups.length));
  } else {
    const checked = r.checked ?? [];
    const flagged = checked.filter((c) => findingsFor(r, c.article.id).some((x) => x.f.kind === 'conflict' || x.f.kind === 'duplicate'));
    L.push(
      `## Helplint: ${
        !checked.length
          ? 'no changed articles to check'
          : flagged.length
            ? `${flagged.length} of ${checked.length} changed article${checked.length === 1 ? '' : 's'} overlap${flagged.length === 1 ? 's' : ''} existing docs`
            : `${checked.length} changed article${checked.length === 1 ? '' : 's'} checked, no duplicates or conflicts`
      }`,
      '',
    );
    L.push(`Checked against ${r.articles} articles in \`${r.source}\` · **${r.counts.conflicts}** conflict${r.counts.conflicts === 1 ? '' : 's'} · **${r.counts.duplicates}** duplicate${r.counts.duplicates === 1 ? '' : 's'}`, '');
    for (const c of checked.slice(0, MD_LIMIT)) {
      const fs = findingsFor(r, c.article.id);
      const bad = fs.filter((x) => x.f.kind !== 'related');
      if (!bad.length) continue;
      L.push(`#### ${art(c.article)}`, '');
      for (const { f, other, mine } of bad) {
        L.push(`- ${f.kind === 'conflict' ? '**Conflict** with' : '**Duplicate** of'} ${art(other)} · similarity ${f2(f.similarity)}`);
        for (const x of quotesOf(f)) L.push(`  > this: ${q(mine ? x.a : x.b)}<br>`, `  > other: ${q(mine ? x.b : x.a)}`, '');
        if (f.reason) L.push(`  <br><sub>${esc(reasonOf(f))}</sub>`);
      }
      const rel = fs.filter((x) => x.f.kind === 'related');
      if (rel.length) L.push('', `<sub>Related, not counted: ${rel.map(({ f, other }) => `${art(other)} ${f2(f.similarity)}`).join(', ')}</sub>`);
      L.push('');
    }
    const clean = checked.filter((c) => !findingsFor(r, c.article.id).some((x) => x.f.kind !== 'related'));
    if (clean.length) {
      L.push(`No duplicates or conflicts: ${clean.slice(0, MD_LIMIT).map((c) => art(c.article)).join(', ')}${clean.length > MD_LIMIT ? ` and ${clean.length - MD_LIMIT} more` : ''}`, '');
    }
  }
  for (const n of r.notes) L.push(`> [!NOTE]`, `> ${esc(n)}`, '');
  L.push(meta, '');
  return L.join('\n');
}

// ------------------------------------------------------------------ JSON / dispatch

export const formatJson = (r: Report) => JSON.stringify(r, null, 2) + '\n';

export function formatReport(r: Report, format: Format, opts: { color?: boolean; linkBase?: string } = {}): string {
  return format === 'json' ? formatJson(r) : format === 'markdown' ? formatMarkdown(r, opts) : formatText(r, opts);
}

/** Format implied by an --out file name, else `fallback`. */
export function formatForFile(file: string, fallback: Format): Format {
  if (/\.json$/i.test(file)) return 'json';
  if (/\.(md|markdown)$/i.test(file)) return 'markdown';
  if (/\.(txt|log)$/i.test(file)) return 'text';
  return fallback;
}
