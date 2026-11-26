/**
 * LLM judge: classify candidate pairs as duplicate / conflict / related / distinct.
 * Calls Anthropic or OpenAI directly from the browser with the user's own key (never stored or logged here).
 */
import type { Article, Pair, PairKind, Verdict } from './types.ts';
import { chooseKeep } from './pairs.ts';
import { cleanText } from './text.ts';

export type JudgeProvider = 'anthropic' | 'openai';

export const DEFAULT_JUDGE_MODEL: Record<JudgeProvider, string> = {
  anthropic: 'claude-haiku-5-5',
  openai: 'gpt-5-mini',
};

export const JUDGE_MODELS: { provider: JudgeProvider; id: string; label: string }[] = [
  { provider: 'anthropic', id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (fast, cheapest)' },
  { provider: 'anthropic', id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (more careful)' },
  { provider: 'openai', id: 'gpt-5-mini', label: 'GPT-5 mini' },
];

/** USD per 1M tokens (input, output). Used only for estimates. */
export const JUDGE_PRICES: Record<string, { input: number; output: number }> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'gpt-5-mini': { input: 0.25, output: 2 },
  'gpt-5-nano': { input: 0.05, output: 0.4 },
  'gpt-5': { input: 1.25, output: 10 },
};

/** Article bodies longer than this are cut (with a marker) before being sent to the LLM. */
export const MAX_ARTICLE_CHARS = 12000;

// ------------------------------------------------------------------ prompt

export const JUDGE_SYSTEM_PROMPT = `You audit a customer help center / knowledge base. You get two articles, A and B, that a similarity search flagged as possibly overlapping. Decide how they relate.

Labels:
- "duplicate": both answer the same customer question with the same substance; one could replace the other without losing anything important. Wording, structure, length and minor extra tips may differ.
- "conflict": both address the same question or fact but contradict each other — different numbers, limits, prices, deadlines, steps, menu paths, requirements or policy. A customer would get a different answer depending on which article they read. This wins over "duplicate" when two otherwise-duplicate articles disagree on a fact.
- "related": same product area or topic, but they answer different questions or cover different tasks (e.g. "reset password" vs "change email", "cancel subscription" vs "pause subscription"). Both should stay.
- "distinct": not meaningfully related.

Rules:
- Judge only from the text. Different wording or extra detail is NOT a conflict; a conflict needs two statements that cannot both be true.
- For "conflict", quote the contradicting statements verbatim (short, one sentence or less each) in "conflicts": "a" from article A, "b" from article B. Otherwise "conflicts" is [].
- For "duplicate", set "keep" to the id of the article to keep (the more complete and up-to-date one; prefer the newer "updated" date when content is equivalent). Otherwise "keep" is null.
- "reason": at most two short sentences for a help-center editor, mention the concrete difference or overlap. Write it in the language of the articles.
- "confidence": number from 0 to 1.
Reply with JSON only: {"kind": "...", "confidence": 0.0, "reason": "...", "conflicts": [{"a": "...", "b": "..."}], "keep": null}`;

/** JSON schema of the reply (Anthropic structured outputs / OpenAI strict json_schema compatible). */
export const VERDICT_SCHEMA = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['duplicate', 'conflict', 'related', 'distinct'] },
    confidence: { type: 'number' },
    reason: { type: 'string' },
    conflicts: {
      type: 'array',
      items: {
        type: 'object',
        properties: { a: { type: 'string' }, b: { type: 'string' } },
        required: ['a', 'b'],
        additionalProperties: false,
      },
    },
    keep: { anyOf: [{ type: 'string' }, { type: 'null' }] },
  },
  required: ['kind', 'confidence', 'reason', 'conflicts', 'keep'],
  additionalProperties: false,
} as const;

function articleBlock(label: 'A' | 'B', a: Article): string {
  let body = cleanText(a.body);
  if (body.length > MAX_ARTICLE_CHARS) body = body.slice(0, MAX_ARTICLE_CHARS) + ' […truncated]';
  const meta = [`id: ${a.id}`];
  if (a.category) meta.push(`category: ${a.category}`);
  if (a.folder) meta.push(`folder: ${a.folder}`);
  if (a.updatedAt) meta.push(`updated: ${a.updatedAt.slice(0, 10)}`);
  if (a.locale) meta.push(`locale: ${a.locale}`);
  return `<article_${label} ${meta.join('; ')}>\nTitle: ${cleanText(a.title)}\n\n${body}\n</article_${label}>`;
}

/** The user message for one pair. */
export function buildJudgePrompt(pair: Pair & { facts?: { a: string; b: string }[] }, a: Article, b: Article): string {
  const lv = Object.entries(pair.levels)
    .map(([k, v]) => `${k} ${Number(v).toFixed(2)}`)
    .join(', ');
  let hint = '';
  if (pair.facts?.length) {
    hint =
      '\nSimilar sentences with different numbers (may or may not be a real contradiction — check the context):\n' +
      pair.facts.map((f) => `- A: "${f.a}"\n  B: "${f.b}"`).join('\n');
  }
  return `${articleBlock('A', a)}\n\n${articleBlock('B', b)}\n\nSearch signals: embedding similarity ${pair.similarity.toFixed(2)} (${lv || 'sentence level'}); word overlap ${pair.lexical.toFixed(2)}.${hint}\nClassify the pair. JSON only.`;
}

// ------------------------------------------------------------------ parsing

/** Extract the first balanced {...} JSON object from free text (handles ```json fences, prose around it). */
export function extractJsonObject(text: string): unknown {
  const t = text.trim();
  const fence = t.match(/```(?:json|JSON)?\s*([\s\S]*?)```/);
  const candidates = fence ? [fence[1], t] : [t];
  for (const c of candidates) {
    let start = c.indexOf('{');
    while (start !== -1) {
      let depth = 0;
      let inStr = false;
      let esc = false;
      for (let i = start; i < c.length; i++) {
        const ch = c[i];
        if (inStr) {
          if (esc) esc = false;
          else if (ch === '\\') esc = true;
          else if (ch === '"') inStr = false;
          continue;
        }
        if (ch === '"') inStr = true;
        else if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            const raw = c.slice(start, i + 1);
            try {
              return JSON.parse(raw);
            } catch {
              try {
                return JSON.parse(raw.replace(/,\s*([}\]])/g, '$1'));
              } catch {
                break;
              }
            }
          }
        }
      }
      start = c.indexOf('{', start + 1);
    }
  }
  throw new Error('No JSON object found in the model reply');
}

const KIND_ALIASES: Record<string, PairKind> = {
  duplicate: 'duplicate', duplicates: 'duplicate', dup: 'duplicate', same: 'duplicate',
  conflict: 'conflict', conflicting: 'conflict', contradiction: 'conflict', contradictory: 'conflict', contradicts: 'conflict',
  related: 'related', similar: 'related', overlap: 'related', overlapping: 'related',
  distinct: 'distinct', different: 'distinct', unrelated: 'distinct', none: 'distinct',
};

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : v === null || v === undefined ? '' : String(v).trim();
}

/** Keep the first two sentences, max ~320 chars. */
function twoSentences(s: string): string {
  const parts = s.replace(/\s+/g, ' ').split(/(?<=[.!?…])\s+(?=[\p{Lu}\p{N}"“«])/u);
  let out = parts.slice(0, 2).join(' ').trim();
  if (out.length > 320) out = out.slice(0, 317).trimEnd() + '…';
  return out;
}

/**
 * Turn a model reply (JSON, fenced JSON, or JSON with prose around it) into a Verdict.
 * Throws if no usable JSON / kind is found.
 */
export function parseVerdict(text: string, pair: Pick<Pair, 'a' | 'b'>, model: string, articles?: { a?: Article; b?: Article }): Verdict {
  const obj = extractJsonObject(text) as Record<string, unknown>;
  if (!obj || typeof obj !== 'object') throw new Error('Model reply is not a JSON object');
  const rawKind = str(obj.kind ?? obj.label ?? obj.verdict ?? obj.classification).toLowerCase();
  let kind = KIND_ALIASES[rawKind];
  if (!kind && (obj.duplicate === 1 || obj.duplicate === true)) kind = 'duplicate';
  if (!kind) throw new Error(`Unknown verdict kind "${rawKind}"`);

  let confidence = typeof obj.confidence === 'number' ? obj.confidence : parseFloat(str(obj.confidence));
  if (str(obj.confidence).endsWith('%') || confidence > 1) confidence = confidence / 100;
  if (!Number.isFinite(confidence)) confidence = 0.5;
  confidence = Math.min(1, Math.max(0, Math.round(confidence * 100) / 100));

  const verdict: Verdict = { kind, confidence, reason: twoSentences(str(obj.reason ?? obj.explanation)), model };

  if (kind === 'conflict') {
    const raw = Array.isArray(obj.conflicts) ? obj.conflicts : [];
    const conflicts = raw
      .map((c: unknown) => {
        if (Array.isArray(c)) return { a: str(c[0]), b: str(c[1]) };
        if (c && typeof c === 'object') {
          const o = c as Record<string, unknown>;
          return { a: str(o.a ?? o.A ?? o.articleA ?? o.article_a), b: str(o.b ?? o.B ?? o.articleB ?? o.article_b) };
        }
        return { a: '', b: '' };
      })
      .filter((c) => c.a || c.b);
    if (conflicts.length) verdict.conflicts = conflicts;
  }

  if (kind === 'duplicate') {
    const k = str(obj.keep);
    if (k === pair.a || k === pair.b) verdict.keep = k;
    else if (/^(a|article[ _]?a)$/i.test(k)) verdict.keep = pair.a;
    else if (/^(b|article[ _]?b)$/i.test(k)) verdict.keep = pair.b;
    else if (articles?.a && articles?.b) verdict.keep = chooseKeep(articles.a, articles.b);
  }
  return verdict;
}

// ------------------------------------------------------------------ cost estimate

export interface CostEstimate {
  model: string;
  pairs: number;
  inputTokens: number;
  outputTokens: number;
  /** estimated USD (0 when the model has no known price — see `priced`) */
  usd: number;
  priced: boolean;
}

const approxTokens = (chars: number) => Math.ceil(chars / 3.6);
const OUTPUT_TOKENS_PER_PAIR = 220; // JSON verdict + a little reasoning

/** Rough token / cost estimate before running judgePairs (≈ chars / 3.6 tokens). */
export function estimateJudgeCost(pairs: Pair[], articles: Article[], model: string): CostEstimate {
  const byId = new Map(articles.map((a) => [a.id, a]));
  let input = 0;
  for (const p of pairs) {
    const a = byId.get(p.a);
    const b = byId.get(p.b);
    if (!a || !b) continue;
    input += approxTokens(JUDGE_SYSTEM_PROMPT.length + buildJudgePrompt(p, a, b).length) + 10;
  }
  const output = pairs.length * OUTPUT_TOKENS_PER_PAIR;
  const price = JUDGE_PRICES[model];
  return {
    model,
    pairs: pairs.length,
    inputTokens: input,
    outputTokens: output,
    usd: price ? Math.round(((input * price.input + output * price.output) / 1e6) * 10000) / 10000 : 0,
    priced: !!price,
  };
}

// ------------------------------------------------------------------ API calls

export class JudgeHttpError extends Error {
  status: number;
  retryAfterMs?: number;
  constructor(status: number, message: string, retryAfterMs?: number) {
    super(message);
    this.name = 'JudgeHttpError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface JudgeOptions {
  provider: JudgeProvider;
  apiKey: string;
  model?: string;
  /** parallel requests, default 4 */
  concurrency?: number;
  onProgress?(done: number, total: number): void;
  /** called as soon as each pair is judged (for streaming UI updates) */
  onResult?(pair: Pair, index: number): void;
  /** called when a pair still fails after retries; the pair is returned without a new verdict */
  onError?(pair: Pair, error: Error): void;
  onUsage?(u: { inputTokens: number; outputTokens: number }): void;
  signal?: AbortSignal;
  /** retries on 429 / 5xx / network errors, default 4 */
  maxRetries?: number;
  /** override the API base URL (e.g. a proxy) */
  baseUrl?: string;
  /** injectable for tests */
  fetch?: typeof fetch;
}

type CallResult = { text: string; inputTokens: number; outputTokens: number };

function abortError(): Error {
  const e = new Error('Aborted');
  e.name = 'AbortError';
  return e;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function retryAfter(res: Response): number | undefined {
  const h = res.headers.get('retry-after');
  if (!h) return undefined;
  const s = Number(h);
  if (Number.isFinite(s)) return s * 1000;
  const d = Date.parse(h);
  return Number.isFinite(d) ? Math.max(0, d - Date.now()) : undefined;
}

async function errorMessage(res: Response): Promise<string> {
  try {
    const j = (await res.json()) as { error?: { message?: string } | string };
    const m = typeof j.error === 'string' ? j.error : j.error?.message;
    return m ? `${res.status}: ${m}` : `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

async function callAnthropic(
  opts: JudgeOptions,
  model: string,
  user: string,
  structured: boolean,
): Promise<CallResult> {
  const f = opts.fetch ?? fetch;
  const body: Record<string, unknown> = {
    model,
    max_tokens: 2048,
    system: JUDGE_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: user }],
    output_config: structured
      ? { effort: 'low', format: { type: 'json_schema', schema: VERDICT_SCHEMA } }
      : { effort: 'low' },
  };
  const res = await f(`${opts.baseUrl ?? 'https://api.anthropic.com'}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': opts.apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify(body),
    signal: opts.signal,
  });
  if (!res.ok) throw new JudgeHttpError(res.status, await errorMessage(res), retryAfter(res));
  const j = (await res.json()) as {
    content?: { type: string; text?: string }[];
    stop_reason?: string;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  if (j.stop_reason === 'refusal') throw new Error('The model declined to classify this pair');
  const text = (j.content ?? [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text ?? '')
    .join('');
  return { text, inputTokens: j.usage?.input_tokens ?? 0, outputTokens: j.usage?.output_tokens ?? 0 };
}

async function callOpenAI(opts: JudgeOptions, model: string, user: string, structured: boolean): Promise<CallResult> {
  const f = opts.fetch ?? fetch;
  const reasoning = /^(gpt-5|o\d)/.test(model);
  const body: Record<string, unknown> = {
    model,
    messages: [
      { role: 'system', content: JUDGE_SYSTEM_PROMPT },
      { role: 'user', content: user },
    ],
    max_completion_tokens: reasoning ? 4096 : 1024,
  };
  if (reasoning) body.reasoning_effort = 'low';
  body.response_format = structured
    ? { type: 'json_schema', json_schema: { name: 'verdict', strict: true, schema: VERDICT_SCHEMA } }
    : { type: 'json_object' };
  const res = await f(`${opts.baseUrl ?? 'https://api.openai.com'}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.apiKey}` },
    body: JSON.stringify(body),
    signal: opts.signal,
  });
  if (!res.ok) throw new JudgeHttpError(res.status, await errorMessage(res), retryAfter(res));
  const j = (await res.json()) as {
    choices?: { message?: { content?: string; refusal?: string } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const msg = j.choices?.[0]?.message;
  if (msg?.refusal) throw new Error('The model declined to classify this pair');
  return { text: msg?.content ?? '', inputTokens: j.usage?.prompt_tokens ?? 0, outputTokens: j.usage?.completion_tokens ?? 0 };
}

const isRetryable = (e: unknown) =>
  e instanceof JudgeHttpError ? e.status === 408 || e.status === 409 || e.status === 429 || e.status >= 500 : e instanceof TypeError; // fetch network errors are TypeErrors
const isFatal = (e: unknown) => e instanceof JudgeHttpError && (e.status === 401 || e.status === 403 || e.status === 404);

/** Judge one pair: API call with retries (exponential backoff + jitter, honours retry-after) and parsing. */
export async function judgePair(pair: Pair, a: Article, b: Article, opts: JudgeOptions): Promise<Verdict> {
  const model = opts.model ?? DEFAULT_JUDGE_MODEL[opts.provider];
  const user = buildJudgePrompt(pair, a, b);
  const maxRetries = opts.maxRetries ?? 4;
  let structured = true;
  let parseRetried = false;
  for (let attempt = 0; ; attempt++) {
    if (opts.signal?.aborted) throw abortError();
    try {
      const r =
        opts.provider === 'anthropic'
          ? await callAnthropic(opts, model, user, structured)
          : await callOpenAI(opts, model, user, structured);
      opts.onUsage?.({ inputTokens: r.inputTokens, outputTokens: r.outputTokens });
      try {
        return parseVerdict(r.text, pair, model, { a, b });
      } catch (e) {
        if (parseRetried) throw e;
        parseRetried = true; // one more try on unparsable output
        continue;
      }
    } catch (e) {
      if ((e as Error)?.name === 'AbortError' || opts.signal?.aborted) throw abortError();
      // structured outputs rejected (older model / org setting) → retry once with plain JSON instructions
      if (structured && e instanceof JudgeHttpError && e.status === 400 && /output_config|format|json_schema|response_format/i.test(e.message)) {
        structured = false;
        continue;
      }
      if (isFatal(e) || !isRetryable(e) || attempt >= maxRetries) throw e;
      const base = Math.min(30000, 1000 * 2 ** attempt);
      const hinted = e instanceof JudgeHttpError ? e.retryAfterMs : undefined;
      const wait = hinted !== undefined ? Math.min(hinted, 60000) : base * (0.75 + Math.random() * 0.5);
      await sleep(wait, opts.signal);
    }
  }
}

/**
 * Judge every pair with an LLM. Returns copies of the pairs with `verdict` set
 * (pairs that failed after retries keep their previous verdict, if any, and are reported via onError).
 * Auth errors (401/403/404) and aborts reject the whole call.
 */
export async function judgePairs(pairs: Pair[], articles: Article[], opts: JudgeOptions): Promise<Pair[]> {
  const byId = new Map(articles.map((a) => [a.id, a]));
  const out = pairs.map((p) => ({ ...p }));
  const total = pairs.length;
  let next = 0;
  let done = 0;
  let fatal: unknown = null;
  opts.onProgress?.(0, total);

  const worker = async () => {
    while (next < total && !fatal) {
      const i = next++;
      const p = out[i];
      const a = byId.get(p.a);
      const b = byId.get(p.b);
      try {
        if (!a || !b) throw new Error(`Unknown article id in pair ${p.a} / ${p.b}`);
        p.verdict = await judgePair(p, a, b, opts);
        opts.onResult?.(p, i);
      } catch (e) {
        if ((e as Error)?.name === 'AbortError' || isFatal(e)) {
          fatal = fatal ?? e;
          return;
        }
        opts.onError?.(p, e instanceof Error ? e : new Error(String(e)));
      }
      done++;
      opts.onProgress?.(done, total);
    }
  };
  const n = Math.max(1, Math.min(opts.concurrency ?? 4, total || 1));
  await Promise.all(Array.from({ length: n }, worker));
  if (fatal) throw fatal;
  return out;
}
