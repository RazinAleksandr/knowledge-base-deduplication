import type { Article, KnowledgeBase } from '../engine/types.ts';

/**
 * Knowledge-base exports → articles. Supported:
 * - the 2025 Python version's flat JSON (solution_id, title, description_text, category, folder)
 *   and its hierarchical Freshdesk format (categories → folders → solutions),
 * - Zendesk Help Center (`{ articles: [...] }`), Intercom (`{ data: [...] }`), Freshdesk solutions arrays,
 * - the demo dataset format, any JSON array with a title and a body-like field,
 * - CSV / TSV, Markdown files (one article per file; folder = category).
 */

export class ImportError extends Error {}

type Obj = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const pick = (o: Obj, keys: string[]) => {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k];
  return undefined;
};
const BODY = ['body', 'description_text', 'description', 'content', 'text', 'html', 'body_html', 'answer', 'markdown'];
const TITLE = ['title', 'name', 'subject', 'question', 'heading'];
const ID = ['id', 'solution_id', 'solutionId', 'article_id', 'uuid', 'slug'];
const URL_KEYS = ['html_url', 'url', 'link', 'permalink'];
const UPDATED = ['updated_at', 'updatedAt', 'edited_at', 'modified', 'last_updated', 'updated'];

function toArticle(o: Obj, i: number, extra: Partial<Article> = {}): Article | null {
  const title = str(pick(o, TITLE)).trim();
  const body = str(pick(o, BODY));
  if (!title && !body.trim()) return null;
  const updated = pick(o, UPDATED);
  return {
    id: str(pick(o, ID) ?? `A-${i + 1}`),
    title: title || body.slice(0, 80),
    body,
    category: str(pick(o, ['category', 'category_name', 'section', 'collection'])) || undefined,
    folder: str(pick(o, ['folder', 'folder_name', 'section_name'])) || undefined,
    url: str(pick(o, URL_KEYS)) || undefined,
    updatedAt: typeof updated === 'number' ? new Date(updated * (updated < 1e12 ? 1000 : 1)).toISOString() : str(updated) || undefined,
    locale: str(o.locale) || undefined,
    ...extra,
  };
}

/** Freshdesk-style hierarchy used by the 2025 version (`raw_input: true`). */
function flattenHierarchy(nodes: Obj[]): Article[] {
  const out: Article[] = [];
  const walk = (node: Obj, category: string, folder?: string) => {
    for (const s of (node.solutions as Obj[] | undefined) ?? []) {
      const a = toArticle(s, out.length, { category, folder });
      if (a) out.push(a);
    }
    for (const f of (node.folders as Obj[] | undefined) ?? []) walk(f, category, str(f.name));
  };
  for (const n of nodes) walk(n, str(n.name));
  return out;
}

export function articlesFromJson(data: unknown): Article[] {
  if (Array.isArray(data)) {
    if (data.length && typeof data[0] === 'object' && data[0] && ('solutions' in data[0] || 'folders' in data[0])) {
      return flattenHierarchy(data as Obj[]);
    }
    return (data as Obj[]).map((o, i) => (o && typeof o === 'object' ? toArticle(o, i) : null)).filter((a): a is Article => !!a);
  }
  if (data && typeof data === 'object') {
    const o = data as Obj;
    for (const key of ['articles', 'data', 'items', 'solutions', 'results', 'pages']) {
      if (Array.isArray(o[key])) return articlesFromJson(o[key]);
    }
  }
  throw new ImportError('No articles found in this JSON.');
}

/** Minimal RFC 4180 parser with delimiter detection (comma, semicolon, tab). */
export function parseCsv(text: string): string[][] {
  const head = text.slice(0, 2000);
  const delim = ['\t', ';', ','].map((d) => [d, head.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) row.push(cell), (cell = '');
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

export function articlesFromCsv(text: string): Article[] {
  const rows = parseCsv(text.replace(/^﻿/, ''));
  if (rows.length < 2) throw new ImportError('The CSV needs a header row and at least one article.');
  const header = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  const objs = rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
  const arts = articlesFromJson(objs);
  if (!arts.length) throw new ImportError('No title or body columns found. Use columns like "title" and "body".');
  return arts;
}

/** One Markdown file → article: front-matter or first heading as title, parent folder as category. */
export function articleFromMarkdown(path: string, text: string, i: number): Article {
  let body = text.replace(/^﻿/, '');
  let title = '';
  const fm = body.match(/^---\n([\s\S]*?)\n---\n?/);
  if (fm) {
    title = fm[1].match(/^title:\s*["']?(.+?)["']?\s*$/m)?.[1] ?? '';
    body = body.slice(fm[0].length);
  }
  if (!title) {
    const h = body.match(/^#\s+(.+)$/m);
    if (h) {
      title = h[1].trim();
      body = body.replace(h[0], '');
    }
  }
  const parts = path.split('/').filter(Boolean);
  const file = parts[parts.length - 1] ?? `article-${i + 1}.md`;
  return {
    id: path || file,
    title: title || file.replace(/\.(md|mdx|markdown)$/i, '').replace(/[-_]+/g, ' '),
    body: body.trim(),
    category: parts.length > 1 ? parts[parts.length - 2] : undefined,
    url: path || undefined,
  };
}

/** Files from an <input type=file multiple> or a drop. */
export async function importFiles(files: File[]): Promise<KnowledgeBase> {
  if (!files.length) throw new ImportError('No files.');
  const md = files.filter((f) => /\.(md|mdx|markdown)$/i.test(f.name));
  if (md.length) {
    const articles = await Promise.all(
      md.map(async (f, i) => articleFromMarkdown((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name, await f.text(), i)),
    );
    return finish({ name: commonFolder(md) || 'Markdown docs', articles, source: 'markdown', note: `${md.length} Markdown files` });
  }
  const f = files[0];
  const text = await f.text();
  const name = f.name.replace(/\.[^.]+$/, '');
  if (/\.(csv|tsv|txt)$/i.test(f.name)) return finish({ name, articles: articlesFromCsv(text), source: 'file', note: f.name });
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ImportError('This file is not valid JSON, CSV or Markdown.');
  }
  return finish({ name: (data as { company?: string }).company ?? name, articles: articlesFromJson(data), source: 'file', note: f.name });
}

function commonFolder(files: File[]): string {
  const p = (files[0] as File & { webkitRelativePath?: string }).webkitRelativePath ?? '';
  return p.split('/')[0] ?? '';
}

/** Unique ids, drop empty articles. */
export function finish(kb: KnowledgeBase): KnowledgeBase {
  const seen = new Map<string, number>();
  const articles = kb.articles
    .filter((a) => (a.title + a.body).trim())
    .map((a) => {
      const n = seen.get(a.id) ?? 0;
      seen.set(a.id, n + 1);
      return n ? { ...a, id: `${a.id}~${n + 1}` } : a;
    });
  if (articles.length < 2) throw new ImportError('Need at least two articles to compare.');
  return { ...kb, articles };
}
