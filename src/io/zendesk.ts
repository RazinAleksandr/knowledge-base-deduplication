import type { KnowledgeBase } from '../engine/types.ts';
import { articlesFromJson, finish, ImportError } from './import.ts';

/**
 * Public Zendesk help centers expose their articles at /api/v2/help_center/<locale>/articles.json
 * with `Access-Control-Allow-Origin: *`, so the browser can read them directly — no key, no server.
 */
export function zendeskEndpoint(input: string): { origin: string; locale: string | null; api: string } {
  let s = input.trim();
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new ImportError('That does not look like a web address.');
  }
  const locale = u.pathname.match(/\/hc\/([a-z]{2}(?:-[a-z0-9]{2,4})?)\b/i)?.[1]?.toLowerCase() ?? null;
  const api = `${u.origin}/api/v2/help_center/${locale ? `${locale}/` : ''}articles.json`;
  return { origin: u.origin, locale, api };
}

export async function fetchZendesk(
  input: string,
  opts: { limit?: number; signal?: AbortSignal; onProgress?(loaded: number, total: number): void } = {},
): Promise<KnowledgeBase> {
  const { origin, api } = zendeskEndpoint(input);
  const limit = opts.limit ?? 1500;
  const raw: unknown[] = [];
  let next: string | null = `${api}?per_page=100&sort_by=position`;
  let total = 0;
  while (next && raw.length < limit) {
    let res: Response;
    try {
      res = await fetch(next, { signal: opts.signal });
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      throw new ImportError(`Could not reach ${origin}. Only public Zendesk help centers can be read from the browser.`);
    }
    if (!res.ok) throw new ImportError(`${origin} answered ${res.status}. Is it a public Zendesk help center?`);
    const page = (await res.json()) as { articles?: unknown[]; next_page?: string | null; count?: number };
    if (!Array.isArray(page.articles)) throw new ImportError(`${origin} did not return Zendesk articles.`);
    raw.push(...page.articles.filter((a) => !(a as { draft?: boolean }).draft));
    total = page.count ?? raw.length;
    opts.onProgress?.(raw.length, Math.min(total, limit));
    next = page.next_page ?? null;
  }
  const host = new URL(origin).hostname;
  return finish({
    name: host,
    articles: articlesFromJson(raw.slice(0, limit)),
    source: 'zendesk',
    note: total > limit ? `first ${limit} of ${total} articles` : `${total} articles`,
  });
}
