import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CliError, collectMarkdownFiles, displayPath, filterChangedFiles, loadSource, markdownArticle } from './sources.ts';

let root: string;
const write = (rel: string, text: string) => {
  const p = path.join(root, rel);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, text);
  return p;
};

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), 'helplint-src-'));
  write('docs/intro.md', '# Intro\n\nWelcome.');
  write('docs/billing/refunds.md', '---\r\ntitle: "Refund policy"\r\n---\r\nWe refund within 14 days.\r\n');
  write('docs/guides/setup.mdx', "import Tabs from '@theme/Tabs';\nexport const meta = {};\n\n# Setup\n\nInstall the app.");
  write('docs/guides/old.markdown', 'Old guide text.');
  write('docs/notes.txt', 'not markdown');
  write('docs/node_modules/pkg/readme.md', '# Dependency');
  write('docs/.git/info.md', '# git');
  write('docs/.vitepress/theme.md', '# theme');
  write('export.json', JSON.stringify({ company: 'Acme', articles: [{ id: 1, title: 'A', body: 'aa' }, { id: 2, title: 'B', body: 'bb' }, { id: 3, title: 'C', body: 'cc' }] }));
  write('export.csv', 'title,body\nA,aa\nB,bb\n');
  write('broken.json', '{ nope');
  write('data.xml', '<x/>');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('Markdown folder collection', () => {
  it('finds .md/.mdx/.markdown recursively, skipping node_modules and dot-folders', () => {
    const files = collectMarkdownFiles(path.join(root, 'docs')).map((f) => path.relative(root, f).split(path.sep).join('/'));
    expect(files).toEqual(['docs/billing/refunds.md', 'docs/guides/old.markdown', 'docs/guides/setup.mdx', 'docs/intro.md']);
  });

  it('articles: id = path relative to cwd, CRLF front matter, MDX imports dropped', () => {
    const a = markdownArticle(path.join(root, 'docs/billing/refunds.md'), root);
    expect(a).toMatchObject({ id: 'docs/billing/refunds.md', title: 'Refund policy', body: 'We refund within 14 days.', category: 'billing', url: 'docs/billing/refunds.md' });
    const m = markdownArticle(path.join(root, 'docs/guides/setup.mdx'), root);
    expect(m.title).toBe('Setup');
    expect(m.body).toBe('Install the app.');
  });

  it('displayPath: relative inside cwd, absolute outside', () => {
    expect(displayPath(path.join(root, 'docs/intro.md'), root)).toBe('docs/intro.md');
    const outside = path.join(tmpdir(), 'elsewhere', 'x.md');
    expect(displayPath(outside, path.join(root, 'docs'))).toBe(outside.split(path.sep).join('/'));
  });
});

describe('loadSource', () => {
  it('folder → one article per Markdown file, with the file map', async () => {
    const { kb, files } = await loadSource('docs', { cwd: root });
    expect(kb).toMatchObject({ name: 'docs', source: 'markdown' });
    expect(kb.articles.map((a) => a.id)).toEqual(['docs/billing/refunds.md', 'docs/guides/old.markdown', 'docs/guides/setup.mdx', 'docs/intro.md']);
    expect(files.get('docs/intro.md')).toBe(path.join(root, 'docs/intro.md'));
  });

  it('JSON export (name from "company"), CSV, --max', async () => {
    const j = await loadSource('export.json', { cwd: root, max: 2 });
    expect(j.kb.name).toBe('Acme');
    expect(j.kb.articles.map((a) => a.id)).toEqual(['1', '2']);
    expect(j.kb.note).toBe('first 2 of 3 articles');
    const c = await loadSource(path.join(root, 'export.csv'), { cwd: '/' });
    expect(c.kb.articles.map((a) => a.title)).toEqual(['A', 'B']);
  });

  it('clear errors for missing, broken and unsupported sources', async () => {
    await expect(loadSource('missing', { cwd: root })).rejects.toThrow(/Not found: missing/);
    await expect(loadSource('broken.json', { cwd: root })).rejects.toThrow(/not valid JSON/);
    await expect(loadSource('data.xml', { cwd: root })).rejects.toThrow(CliError);
    mkdirSync(path.join(root, 'empty'), { recursive: true });
    await expect(loadSource('empty', { cwd: root })).rejects.toThrow(/No Markdown files/);
  });
});

describe('changed-files filtering', () => {
  const cwd = '/repo';
  const present = new Set(['/repo/docs/a.md', '/repo/docs/sub/b.mdx', '/repo/README.md', '/repo/docs/node_modules/x.md', '/repo/.github/PULL_REQUEST_TEMPLATE.md', '/repo/docs/c.markdown']);
  const exists = (p: string) => present.has(p);
  const paths = [
    'docs/a.md',
    'docs/sub/b.mdx',
    'docs/deleted.md', // removed in the PR
    'README.md', // outside docs
    'src/app.ts', // not Markdown
    'docs/node_modules/x.md',
    '.github/PULL_REQUEST_TEMPLATE.md',
    '',
    '  docs/a.md  ', // duplicate with whitespace
    'docs/c.markdown',
  ];

  it('keeps existing Markdown files inside the root', () => {
    expect(filterChangedFiles(paths, { cwd, root: 'docs', exists })).toEqual(['/repo/docs/a.md', '/repo/docs/c.markdown', '/repo/docs/sub/b.mdx']);
  });

  it('without a root: every existing Markdown file outside node_modules / dot-folders', () => {
    expect(filterChangedFiles(paths, { cwd, exists })).toEqual(['/repo/README.md', '/repo/docs/a.md', '/repo/docs/c.markdown', '/repo/docs/sub/b.mdx']);
  });

  it('root "." and absolute paths', () => {
    expect(filterChangedFiles(['/repo/docs/a.md', '/elsewhere/z.md'], { cwd, root: '.', exists: () => true })).toEqual(['/repo/docs/a.md']);
  });

  it('checks the real file system by default', () => {
    expect(filterChangedFiles(['docs/intro.md', 'docs/gone.md', 'docs/notes.txt'], { cwd: root, root: 'docs' })).toEqual([path.join(root, 'docs/intro.md')]);
  });
});
