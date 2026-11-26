import { describe, expect, it } from 'vitest';
import type { Article, Pair } from '../src/engine/index.ts';
import type { Report } from './report.ts';
import { buildCheckReport, buildScanReport, duplicateGroups, formatForFile, formatJson, formatMarkdown, formatText, shouldFail, summaryLine } from './report.ts';

const articles: Article[] = [
  { id: 'KB-1', title: 'Refund policy', body: 'We refund within 14 days.', url: 'https://help.example/kb-1', updatedAt: '2024-01-01' },
  { id: 'KB-2', title: 'Refunds | how *to* ask', body: 'We refund within 30 days.', updatedAt: '2025-01-01' },
  { id: 'KB-3', title: 'Reset your password', body: 'Click "Forgot password".' },
  { id: 'KB-4', title: 'Forgot password', body: 'Click "Forgot password" on the sign-in page.' },
  { id: 'KB-5', title: 'Password help', body: 'Use the "Forgot password" link to reset it.' },
  { id: 'KB-6', title: 'Change your email', body: 'Edit it in Profile.' },
  { id: 'docs/new.md', title: 'New refund article', body: 'Refunds within 60 days.', url: 'docs/new.md' },
];

const pair = (a: string, b: string, similarity: number, verdict: Pair['verdict'], lexical = 0.2): Pair => ({ a, b, similarity, levels: { body: similarity }, lexical, verdict });

const pairs: Pair[] = [
  pair('KB-1', 'KB-2', 0.95, {
    kind: 'conflict',
    confidence: 0.9,
    reason: 'Different refund windows: 14 vs 30 days.',
    conflicts: [{ a: 'We refund within 14 days.', b: 'We refund within 30 days.' }],
    model: 'claude-haiku-5-5',
  }),
  pair('KB-3', 'KB-4', 0.97, { kind: 'duplicate', confidence: 0.8, reason: 'Same steps.', keep: 'KB-4', model: 'claude-haiku-5-5' }, 0.6),
  pair('KB-4', 'KB-5', 0.93, { kind: 'duplicate', confidence: 0.7, reason: 'Same question.', keep: 'KB-4', model: 'claude-haiku-5-5' }),
  pair('KB-3', 'KB-6', 0.9, { kind: 'related', confidence: 0.6, reason: 'Both about the account.', model: 'claude-haiku-5-5' }),
];

const meta = { version: '1.2.3', source: 'docs', name: 'Acme help', embeddingModel: 'Xenova/multilingual-e5-small', judge: 'claude-haiku-5-5', now: new Date('2026-11-26T00:00:00Z') };
const scan = buildScanReport(articles.slice(0, 6), pairs, 50, meta);

describe('report model', () => {
  it('groups duplicates and picks the voted article to keep', () => {
    const groups = duplicateGroups(pairs, new Map(articles.map((a) => [a.id, a])));
    expect(groups).toHaveLength(1);
    expect(groups[0].keep.id).toBe('KB-4');
    expect(groups[0].others.map((o) => [o.article.id, o.similarity])).toEqual([
      ['KB-3', 0.97],
      ['KB-5', 0.93],
    ]);
  });

  it('keep falls back to the newer article when nobody voted', () => {
    const g = duplicateGroups([pair('KB-1', 'KB-2', 0.96, { kind: 'duplicate', confidence: 0.6, reason: 'x', model: 'heuristic' })], new Map(articles.map((a) => [a.id, a])));
    expect(g[0].keep.id).toBe('KB-2');
  });

  it('counts and fail-on', () => {
    expect(scan.counts).toEqual({ conflicts: 1, duplicates: 2, duplicateGroups: 1, related: 1 });
    expect(shouldFail(scan, 'conflict')).toBe(true);
    expect(shouldFail(scan, 'duplicate')).toBe(true);
    expect(shouldFail(scan, 'any')).toBe(true);
    expect(shouldFail(scan, 'none')).toBe(false);
    const clean = buildScanReport(articles, [pairs[3]], 100, meta);
    expect(shouldFail(clean, 'any')).toBe(false);
    const dupOnly = buildScanReport(articles, [pairs[1]], 90, meta);
    expect([shouldFail(dupOnly, 'conflict'), shouldFail(dupOnly, 'duplicate')]).toEqual([false, true]);
    expect(summaryLine(scan)).toBe('1 conflict · 1 duplicate group (2 pairs) · health 50/100');
  });
});

describe('text report', () => {
  const text = formatText(scan);
  it('conflicts first with quotes, then duplicate groups with keep, counts and health', () => {
    expect(text.indexOf('CONFLICTS  1')).toBeLessThan(text.indexOf('DUPLICATES  1 group · 2 pairs'));
    expect(text).toContain('A: “We refund within 14 days.”');
    expect(text).toContain('B: “We refund within 30 days.”');
    expect(text).toMatch(/keep\s+KB-4\s+Forgot password/);
    expect(text).toMatch(/merge KB-3\s+Reset your password\s+similarity 0\.97 · 60% same wording/);
    expect(text).toContain('RELATED  1 pair');
    expect(text).toContain('HEALTH  50/100');
    expect(text).not.toContain('\x1b[');
  });
  it('colors only when asked', () => {
    expect(formatText(scan, { color: true })).toContain('\x1b[31m');
  });
  it('heuristic reasons do not repeat the quotes', () => {
    const r = buildScanReport(articles, [
      pair('KB-1', 'KB-2', 0.95, {
        kind: 'conflict',
        confidence: 0.5,
        reason: 'Nearly the same sentence states different numbers: “We refund within 14 days.” vs “We refund within 30 days.”.',
        conflicts: [{ a: 'We refund within 14 days.', b: 'We refund within 30 days.' }],
        model: 'heuristic',
      }),
    ], 98, { ...meta, judge: 'heuristic' });
    const t = formatText(r);
    expect(t).toContain('why Nearly the same sentence states different numbers.');
    expect(t).toContain('verdicts heuristic (no LLM)');
  });
});

describe('Markdown report', () => {
  it('scan: links, escaping, sections', () => {
    const md = formatMarkdown(scan);
    expect(md).toContain('## Helplint: Acme help');
    expect(md).toContain('**Health 50/100**');
    expect(md).toContain('**[Refund policy](https://help.example/kb-1)** (`KB-1`) ↔ **Refunds \\| how \\*to\\* ask** (`KB-2`)');
    expect(md).toContain('> A: “We refund within 14 days.”<br>');
    expect(md).toContain('1. Keep **Forgot password** (`KB-4`) — merge or redirect: **Reset your password** (`KB-3`) (0.97), **Password help** (`KB-5`) (0.93)');
    expect(md).toContain('Helplint 1.2.3');
  });

  it('caps long sections', () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      pair(`X-${i}a`, `X-${i}b`, 0.99, { kind: 'conflict', confidence: 1, reason: 'r', model: 'm' }),
    );
    expect(formatMarkdown(buildScanReport([], many, 0, meta))).toContain('… and 10 more (see the JSON report).');
  });

  it('check: per changed file, relative paths linked with --link-base', () => {
    const r = buildCheckReport(
      articles,
      6,
      [{ id: 'docs/new.md', closest: [{ id: 'KB-1', similarity: 0.95, match: true }] }],
      [
        pair('docs/new.md', 'KB-1', 0.95, {
          kind: 'conflict',
          confidence: 0.9,
          reason: '60 vs 14 days.',
          conflicts: [{ a: 'Refunds within 60 days.', b: 'We refund within 14 days.' }],
          model: 'gpt-5-mini',
        }),
      ],
      { ...meta, judge: 'gpt-5-mini' },
    );
    const md = formatMarkdown(r, { linkBase: 'https://github.com/o/r/blob/abc/' });
    expect(md).toContain('## Helplint: 1 of 1 changed article overlaps existing docs');
    expect(md).toContain('#### **[New refund article](https://github.com/o/r/blob/abc/docs/new.md)** (`docs/new.md`)');
    expect(md).toContain('- **Conflict** with **[Refund policy](https://help.example/kb-1)** (`KB-1`) · similarity 0.95');
    expect(md).toContain('> this: “Refunds within 60 days.”<br>');
    const t = formatText(r);
    expect(t).toMatch(/✗ docs\/new\.md\s+New refund article/);
    expect(t).toMatch(/CONFLICT\s+KB-1/);
    expect(t).toContain('RESULT  1 of 1 article overlap existing ones · 1 conflict · 0 duplicates');
  });

  it('check: nothing flagged', () => {
    const r = buildCheckReport(articles, 6, [{ id: 'docs/new.md', closest: [{ id: 'KB-6', similarity: 0.7, match: false }] }], [], { ...meta, judge: 'heuristic' });
    expect(formatMarkdown(r)).toContain('## Helplint: 1 changed article checked, no duplicates or conflicts');
    expect(formatText(r)).toContain('no overlap · closest KB-6 “Change your email” 0.70');
    expect(shouldFail(r, 'any')).toBe(false);
  });
});

describe('JSON and file formats', () => {
  it('JSON round-trips the report', () => {
    const back = JSON.parse(formatJson(scan)) as Report;
    expect(back).toMatchObject({ tool: 'helplint', command: 'scan', version: '1.2.3', health: 50, counts: scan.counts });
    expect(back.conflicts[0].quotes).toEqual([{ a: 'We refund within 14 days.', b: 'We refund within 30 days.' }]);
  });
  it('format from the --out extension', () => {
    expect(formatForFile('r.json', 'text')).toBe('json');
    expect(formatForFile('r.MD', 'text')).toBe('markdown');
    expect(formatForFile('r.txt', 'json')).toBe('text');
    expect(formatForFile('report', 'markdown')).toBe('markdown');
  });
});
