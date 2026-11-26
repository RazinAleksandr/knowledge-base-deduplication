/** Reading knowledge bases from disk / Zendesk for the CLI. Reuses the browser-safe importers in src/io. */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Article, KnowledgeBase } from '../src/engine/index.ts';
import { articleFromMarkdown, articlesFromCsv, articlesFromJson } from '../src/io/import.ts';
import { fetchZendesk } from '../src/io/zendesk.ts';

/** A problem with the input the user gave us (bad path, unsupported file …) → exit code 2, no stack trace. */
export class CliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliError';
  }
}

export const isMarkdown = (file: string) => /\.(md|mdx|markdown)$/i.test(file);
/** Folders never searched for articles: dependencies and dot-folders (.git, .github, .cache, .vitepress …). */
export const isIgnoredDir = (name: string) => name === 'node_modules' || name.startsWith('.');
export const isUrl = (s: string) => /^https?:\/\//i.test(s.trim());

const isFile = (p: string) => existsSync(p) && statSync(p).isFile();
const toPosix = (p: string) => p.split(path.sep).join('/');

/** All Markdown/MDX files under `dir` (recursive, absolute paths, sorted). Symlinked folders are not followed. */
export function collectMarkdownFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (!isIgnoredDir(e.name)) walk(p);
      } else if (e.isFile() && isMarkdown(e.name)) out.push(p);
    }
  };
  walk(dir);
  return out.sort();
}

/** How an article file is named in reports and used as its id: relative to cwd (posix) when inside it, else absolute. */
export function displayPath(file: string, cwd: string): string {
  const rel = path.relative(cwd, file);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? toPosix(rel) : toPosix(file);
}

/** One Markdown/MDX file → Article (title from front matter / first heading, category = parent folder). */
export function markdownArticle(file: string, cwd: string, i = 0): Article {
  let text = readFileSync(file, 'utf8').replace(/\r\n?/g, '\n');
  // MDX: drop top-level import/export lines (component plumbing, not content)
  if (/\.mdx$/i.test(file)) text = text.replace(/^(import|export)\s[^\n]*$/gm, '');
  return articleFromMarkdown(displayPath(file, cwd), text, i);
}

export interface LoadedSource {
  kb: KnowledgeBase;
  /** Markdown sources: absolute file path per article id (used to exclude checked files from the base) */
  files: Map<string, string>;
}

/**
 * A folder of Markdown/MDX, a .md/.json/.csv/.tsv file or a public Zendesk help-center URL → knowledge base.
 * The result is not passed through `finish()` yet (the caller decides how many articles it needs).
 */
export async function loadSource(
  src: string,
  opts: { cwd: string; max?: number; onProgress?: (msg: string) => void },
): Promise<LoadedSource> {
  const files = new Map<string, string>();
  const cap = (kb: KnowledgeBase): KnowledgeBase =>
    opts.max && kb.articles.length > opts.max
      ? { ...kb, articles: kb.articles.slice(0, opts.max), note: `first ${opts.max} of ${kb.articles.length} articles` }
      : kb;

  if (isUrl(src)) {
    opts.onProgress?.(`Fetching articles from ${src}`);
    const kb = await fetchZendesk(src, {
      limit: opts.max,
      onProgress: (loaded, total) => opts.onProgress?.(`Fetched ${loaded}/${total} articles`),
    });
    return { kb, files };
  }

  const abs = path.resolve(opts.cwd, src);
  if (!existsSync(abs)) throw new CliError(`Not found: ${src}`);
  const name = path.basename(abs).replace(/\.[^.]+$/, '') || abs;

  if (statSync(abs).isDirectory()) {
    const found = collectMarkdownFiles(abs);
    if (!found.length) throw new CliError(`No Markdown files (.md, .mdx, .markdown) found in ${src}`);
    const articles = found.map((f, i) => {
      const a = markdownArticle(f, opts.cwd, i);
      files.set(a.id, f);
      return a;
    });
    return { kb: cap({ name, articles, source: 'markdown', note: `${articles.length} Markdown files` }), files };
  }

  if (isMarkdown(abs)) {
    const a = markdownArticle(abs, opts.cwd);
    files.set(a.id, abs);
    return { kb: { name, articles: [a], source: 'markdown' }, files };
  }
  const text = readFileSync(abs, 'utf8');
  if (/\.(csv|tsv)$/i.test(abs)) return { kb: cap({ name, articles: articlesFromCsv(text), source: 'file', note: src }), files };
  if (/\.json$/i.test(abs)) {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new CliError(`${src} is not valid JSON: ${(e as Error).message}`);
    }
    const company = (data as { company?: unknown } | null)?.company;
    return {
      kb: cap({ name: typeof company === 'string' ? company : name, articles: articlesFromJson(data), source: 'file', note: src }),
      files,
    };
  }
  throw new CliError(`Unsupported source ${src}: use a folder of Markdown files, a .json or .csv export, or a Zendesk URL`);
}

/**
 * Changed paths (from `git diff --name-only` or the GitHub PR files API) → the Markdown files worth checking:
 * Markdown/MDX only, still present (deleted/renamed-away files are dropped), not inside node_modules or a
 * dot-folder, and — when `root` is given — inside `root`. Returns absolute paths, de-duplicated and sorted.
 */
export function filterChangedFiles(
  paths: string[],
  opts: { cwd: string; root?: string; exists?: (abs: string) => boolean },
): string[] {
  const exists = opts.exists ?? isFile;
  const root = opts.root ? path.resolve(opts.cwd, opts.root) : undefined;
  const out = new Set<string>();
  for (const raw of paths) {
    const p = raw.trim();
    if (!p || !isMarkdown(p)) continue;
    const abs = path.resolve(opts.cwd, p);
    const rel = path.relative(root ?? opts.cwd, abs);
    const outside = rel.startsWith('..') || path.isAbsolute(rel);
    if (root && outside) continue;
    const dirs = (outside ? abs : rel).split(path.sep).slice(0, -1);
    if (dirs.some((d) => d && isIgnoredDir(d))) continue;
    if (!exists(abs)) continue;
    out.add(abs);
  }
  return [...out].sort();
}
