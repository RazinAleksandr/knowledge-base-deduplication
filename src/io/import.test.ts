import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { articleFromMarkdown, articlesFromCsv, articlesFromJson, ImportError } from './import.ts';
import { zendeskEndpoint } from './zendesk.ts';

describe('formats of the 2025 Python version', () => {
  it('flat JSON (legacy/sample_kb.json)', () => {
    const data = JSON.parse(fs.readFileSync('legacy/sample_kb.json', 'utf8'));
    const arts = articlesFromJson(data);
    expect(arts.length).toBe(data.length);
    expect(arts[0]).toMatchObject({ id: 'FD-001', category: 'Accounts', folder: 'Passwords' });
    expect(arts[0].body).toContain('reset your password');
  });
  it('hierarchical Freshdesk export (raw_input)', () => {
    const arts = articlesFromJson([
      {
        name: 'Accounts',
        solutions: [{ solutionId: 1, title: 'Reset password', description_text: 'Steps…' }],
        folders: [{ name: 'Passwords', solutions: [{ solutionId: 2, title: 'Password tips', description_text: 'Use a manager' }] }],
      },
    ]);
    expect(arts.map((a) => [a.id, a.category, a.folder])).toEqual([
      ['1', 'Accounts', undefined],
      ['2', 'Accounts', 'Passwords'],
    ]);
  });
});

describe('help-center exports', () => {
  it('Zendesk { articles }', () => {
    const arts = articlesFromJson({ articles: [{ id: 5, title: 'T', body: '<p>B</p>', html_url: 'https://x/hc/5', updated_at: '2026-01-01T00:00:00Z' }] });
    expect(arts[0]).toMatchObject({ id: '5', title: 'T', body: '<p>B</p>', url: 'https://x/hc/5', updatedAt: '2026-01-01T00:00:00Z' });
  });
  it('Intercom { data }, unix timestamps', () => {
    const arts = articlesFromJson({ type: 'list', data: [{ id: 'a1', title: 'T', body: 'B', updated_at: 1700000000 }] });
    expect(arts[0].updatedAt).toBe(new Date(1700000000 * 1000).toISOString());
  });
  it('CSV with quotes, semicolons and a BOM', () => {
    const arts = articlesFromCsv('﻿Title;Body;Category\n"Refunds";"We refund within ""14"" days;\nsee policy";Billing\nExport;Use CSV;Data\n');
    expect(arts).toHaveLength(2);
    expect(arts[0]).toMatchObject({ title: 'Refunds', category: 'Billing' });
    expect(arts[0].body).toBe('We refund within "14" days;\nsee policy');
  });
  it('Markdown with front matter and folders', () => {
    const a = articleFromMarkdown('docs/billing/refunds.md', '---\ntitle: "Refund policy"\n---\nWe refund within 14 days.', 0);
    expect(a).toMatchObject({ id: 'docs/billing/refunds.md', title: 'Refund policy', category: 'billing' });
    const b = articleFromMarkdown('cancel.md', '# Cancel your plan\n\nGo to Billing.', 1);
    expect(b.title).toBe('Cancel your plan');
    expect(b.body).toBe('Go to Billing.');
  });
  it('rejects JSON without articles', () => {
    expect(() => articlesFromJson({ foo: 1 })).toThrow(ImportError);
  });
});

describe('Zendesk URL', () => {
  it('accepts bare hosts and /hc/<locale> pages', () => {
    expect(zendeskEndpoint('help.example.com').api).toBe('https://help.example.com/api/v2/help_center/articles.json');
    expect(zendeskEndpoint('https://support.example.com/hc/en-us/articles/123-Foo').api).toBe(
      'https://support.example.com/api/v2/help_center/en-us/articles.json',
    );
  });
});
