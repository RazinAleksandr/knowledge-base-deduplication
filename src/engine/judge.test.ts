import { describe, expect, it, vi } from 'vitest';
import type { Article, Pair } from './types.ts';
import { buildJudgePrompt, estimateJudgeCost, extractJsonObject, judgePairs, parseVerdict } from './judge.ts';

const pair: Pair = { a: 'a1', b: 'a2', similarity: 0.91, levels: { title: 0.91, body: 0.88 }, lexical: 0.2 };
const articles: Article[] = [
  { id: 'a1', title: 'Refunds', body: '<p>Refunds are possible within <b>14 days</b>.</p>', updatedAt: '2024-02-01' },
  { id: 'a2', title: 'Refund policy', body: 'You can get a refund within 30 days.', updatedAt: '2025-06-01' },
];

describe('parseVerdict', () => {
  it('parses plain JSON', () => {
    const v = parseVerdict('{"kind":"related","confidence":0.7,"reason":"Different questions.","conflicts":[],"keep":null}', pair, 'm');
    expect(v).toEqual({ kind: 'related', confidence: 0.7, reason: 'Different questions.', model: 'm' });
  });

  it('parses fenced ```json blocks and text around them', () => {
    const text = 'Sure! Here is my answer:\n```json\n{\n  "kind": "conflict",\n  "confidence": 0.9,\n  "reason": "Refund window differs: 14 vs 30 days.",\n  "conflicts": [{"a": "within 14 days", "b": "within 30 days"}],\n  "keep": null\n}\n```\nLet me know!';
    const v = parseVerdict(text, pair, 'm');
    expect(v.kind).toBe('conflict');
    expect(v.conflicts).toEqual([{ a: 'within 14 days', b: 'within 30 days' }]);
    expect(v.keep).toBeUndefined();
  });

  it('finds the JSON object inside prose and ignores braces inside strings', () => {
    const v = parseVerdict('Verdict: {"kind": "duplicate", "confidence": "85%", "reason": "Same steps {x}.", "keep": "B"} done.', pair, 'm');
    expect(v.kind).toBe('duplicate');
    expect(v.confidence).toBe(0.85);
    expect(v.reason).toBe('Same steps {x}.');
    expect(v.keep).toBe('a2');
  });

  it('repairs trailing commas and maps kind aliases', () => {
    const v = parseVerdict('{"kind": "Contradiction", "confidence": 1, "reason": "x", "conflicts": [["14 days", "30 days"],],}', pair, 'm');
    expect(v.kind).toBe('conflict');
    expect(v.conflicts).toEqual([{ a: '14 days', b: '30 days' }]);
  });

  it('fills keep for duplicates from article dates when the model omits it, clamps confidence, trims reason', () => {
    const v = parseVerdict(
      '{"kind":"duplicate","confidence":7,"reason":"One. Two. Three sentences are too many."}',
      pair,
      'm',
      { a: articles[0], b: articles[1] },
    );
    expect(v.keep).toBe('a2');
    expect(v.confidence).toBe(0.07);
    expect(v.reason).toBe('One. Two.');
    expect(parseVerdict('{"kind":"duplicate","confidence":-3,"reason":"r","keep":"a1"}', pair, 'm').confidence).toBe(0);
    expect(parseVerdict('{"kind":"duplicate","confidence":0.5,"reason":"r","keep":"a1"}', pair, 'm').keep).toBe('a1');
  });

  it('accepts the legacy {"duplicate": 1} shape', () => {
    expect(parseVerdict('{"duplicate": 1, "reason": "same"}', pair, 'm').kind).toBe('duplicate');
  });

  it('throws on malformed or missing JSON / unknown kind', () => {
    expect(() => parseVerdict('no json here', pair, 'm')).toThrow(/No JSON/);
    expect(() => parseVerdict('{"kind": "duplicate", "reason": "unterminated', pair, 'm')).toThrow();
    expect(() => parseVerdict('{"kind":"maybe"}', pair, 'm')).toThrow(/Unknown verdict kind/);
  });

  it('extractJsonObject skips a broken object and takes the next one', () => {
    expect(extractJsonObject('{broken: } then {"ok": true}')).toEqual({ ok: true });
  });
});

describe('prompt & cost', () => {
  it('builds a prompt with cleaned bodies, ids and dates', () => {
    const p = buildJudgePrompt(pair, articles[0], articles[1]);
    expect(p).toContain('<article_A id: a1; updated: 2024-02-01>');
    expect(p).toContain('Refunds are possible within 14 days.');
    expect(p).not.toContain('<b>');
    expect(p).toContain('embedding similarity 0.91');
  });
  it('estimates tokens and dollars', () => {
    const e = estimateJudgeCost([pair, pair], articles, 'claude-haiku-5-5');
    expect(e.pairs).toBe(2);
    expect(e.inputTokens).toBeGreaterThan(500);
    expect(e.priced).toBe(true);
    expect(e.usd).toBeGreaterThan(0);
    expect(e.usd).toBeLessThan(0.01);
    expect(estimateJudgeCost([pair], articles, 'unknown-model')).toMatchObject({ priced: false, usd: 0 });
  });
});

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}
const anthropicOk = (obj: unknown) =>
  jsonResponse({ content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(obj) }], stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 20 } });

describe('judgePairs', () => {
  const verdict = { kind: 'conflict', confidence: 0.9, reason: 'Refund window differs.', conflicts: [{ a: '14 days', b: '30 days' }], keep: null };

  it('calls the Anthropic Messages API with browser headers and parses the verdict', async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => anthropicOk(verdict));
    const usage = vi.fn();
    const out = await judgePairs([pair], articles, { provider: 'anthropic', apiKey: 'sk-test', fetch: fetchMock as unknown as typeof fetch, onUsage: usage });
    expect(out[0].verdict).toMatchObject({ kind: 'conflict', model: 'claude-haiku-5-5' });
    expect(pair.verdict).toBeUndefined(); // input not mutated
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    const headers = init!.headers as Record<string, string>;
    expect(headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    expect(headers['anthropic-version']).toBe('2023-06-01');
    const body = JSON.parse(init!.body as string);
    expect(body.model).toBe('claude-haiku-5-5');
    expect(body.output_config.format.type).toBe('json_schema');
    expect(body.temperature).toBeUndefined();
    expect(usage).toHaveBeenCalledWith({ inputTokens: 100, outputTokens: 20 });
  });

  it('retries 429 / 529 with backoff (honours retry-after) and then succeeds', async () => {
    let n = 0;
    const fetchMock = vi.fn(async () => {
      n++;
      if (n === 1) return jsonResponse({ error: { message: 'rate limited' } }, 429, { 'retry-after': '0' });
      if (n === 2) return jsonResponse({ error: { message: 'overloaded' } }, 529, { 'retry-after': '0' });
      return anthropicOk(verdict);
    });
    const out = await judgePairs([pair], articles, { provider: 'anthropic', apiKey: 'k', fetch: fetchMock as unknown as typeof fetch });
    expect(n).toBe(3);
    expect(out[0].verdict?.kind).toBe('conflict');
  });

  it('falls back to plain JSON when structured output is rejected', async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetchMock = vi.fn(async (_u: string | URL | Request, init?: RequestInit) => {
      const b = JSON.parse(init!.body as string);
      bodies.push(b);
      if (b.output_config?.format) return jsonResponse({ error: { message: 'output_config.format is not supported' } }, 400);
      return anthropicOk(verdict);
    });
    const out = await judgePairs([pair], articles, { provider: 'anthropic', apiKey: 'k', fetch: fetchMock as unknown as typeof fetch });
    expect(out[0].verdict?.kind).toBe('conflict');
    expect(bodies).toHaveLength(2);
  });

  it('rejects on auth errors without retrying', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: { message: 'invalid x-api-key' } }, 401));
    await expect(judgePairs([pair, pair], articles, { provider: 'anthropic', apiKey: 'bad', fetch: fetchMock as unknown as typeof fetch, concurrency: 1 })).rejects.toThrow(/401/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports per-pair failures via onError and keeps going', async () => {
    let n = 0;
    const fetchMock = vi.fn(async () => (++n <= 2 ? jsonResponse({ content: [{ type: 'text', text: 'not json' }] }) : anthropicOk(verdict)));
    const errors = vi.fn();
    const progress = vi.fn();
    const out = await judgePairs([pair, { ...pair, b: 'a1', a: 'a2' }], articles, {
      provider: 'anthropic',
      apiKey: 'k',
      concurrency: 1,
      fetch: fetchMock as unknown as typeof fetch,
      onError: errors,
      onProgress: progress,
    });
    expect(errors).toHaveBeenCalledTimes(1);
    expect(out[0].verdict).toBeUndefined();
    expect(out[1].verdict?.kind).toBe('conflict');
    expect(progress).toHaveBeenLastCalledWith(2, 2);
  });

  it('aborts', async () => {
    const ctrl = new AbortController();
    const fetchMock = vi.fn(async (_u: string | URL | Request, init?: RequestInit) => {
      ctrl.abort();
      if (init?.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      return anthropicOk(verdict);
    });
    await expect(
      judgePairs([pair, pair, pair], articles, { provider: 'anthropic', apiKey: 'k', fetch: fetchMock as unknown as typeof fetch, signal: ctrl.signal, concurrency: 1 }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('calls OpenAI Chat Completions with a strict json_schema', async () => {
    const fetchMock = vi.fn(async (_u: string | URL | Request, _init?: RequestInit) =>
      jsonResponse({ choices: [{ message: { content: JSON.stringify({ ...verdict, kind: 'related' }) } }], usage: { prompt_tokens: 50, completion_tokens: 10 } }),
    );
    const out = await judgePairs([pair], articles, { provider: 'openai', apiKey: 'sk-o', fetch: fetchMock as unknown as typeof fetch });
    expect(out[0].verdict).toMatchObject({ kind: 'related', model: 'gpt-5-mini' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    const body = JSON.parse(init!.body as string);
    expect(body.response_format.json_schema.strict).toBe(true);
    expect((init!.headers as Record<string, string>).authorization).toBe('Bearer sk-o');
  });
});
