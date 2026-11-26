/**
 * Node-only judge provider: runs the same prompt through the local Claude Code CLI
 * (`claude -p`), using the user's existing login — no API key is read or printed here.
 * Used by scripts/precompute-demo.mjs. Not exported from index.ts (browser bundles must not see child_process).
 */
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import type { Article, Pair, Verdict } from './types.ts';
import { JUDGE_SYSTEM_PROMPT, VERDICT_SCHEMA, buildJudgePrompt, parseVerdict } from './judge.ts';

export interface CliJudgeOptions {
  /** CLI model alias or id, default 'haiku' */
  model?: string;
  /** model name recorded in the verdicts (default: the canonical id reported by the CLI) */
  recordAs?: string;
  concurrency?: number;
  timeoutMs?: number;
  retries?: number;
  bin?: string;
  onProgress?(done: number, total: number): void;
  onResult?(pair: Pair, index: number): void;
  onError?(pair: Pair, error: Error): void;
}

export interface CliCallResult {
  text: string;
  model: string;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
}

/** One `claude -p` call. Runs in the OS temp dir with project-only settings so no CLAUDE.md / user prefs leak in. */
export function runClaudeCli(system: string, user: string, opts: CliJudgeOptions = {}): Promise<CliCallResult> {
  const args = [
    '-p',
    '--model', opts.model ?? 'haiku',
    '--output-format', 'json',
    '--system-prompt', system,
    '--tools', '',
    '--no-session-persistence',
    '--safe-mode',
    '--strict-mcp-config',
    '--setting-sources', 'project',
    '--json-schema', JSON.stringify(VERDICT_SCHEMA),
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(opts.bin ?? 'claude', args, { cwd: tmpdir(), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error('claude CLI timed out'));
    }, opts.timeoutMs ?? 180_000);
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', (d: Buffer) => (err += d.toString()));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      let j: {
        result?: string;
        structured_output?: unknown;
        is_error?: boolean;
        total_cost_usd?: number;
        modelUsage?: Record<string, { inputTokens?: number; outputTokens?: number; cacheCreationInputTokens?: number; cacheReadInputTokens?: number }>;
      };
      try {
        j = JSON.parse(out);
      } catch {
        // stderr may contain diagnostics but never credentials; keep it short anyway
        return reject(new Error(`claude CLI exited with ${code}: ${err.slice(0, 300) || out.slice(0, 300)}`));
      }
      if (j.is_error) return reject(new Error(`claude CLI error: ${String(j.result).slice(0, 300)}`));
      const usage = Object.entries(j.modelUsage ?? {});
      const [model, u] = usage[0] ?? ['unknown', {}];
      resolve({
        text: j.structured_output ? JSON.stringify(j.structured_output) : (j.result ?? ''),
        model,
        costUsd: j.total_cost_usd ?? 0,
        inputTokens: (u.inputTokens ?? 0) + (u.cacheCreationInputTokens ?? 0) + (u.cacheReadInputTokens ?? 0),
        outputTokens: u.outputTokens ?? 0,
      });
    });
    child.stdin.end(user);
  });
}

/** Judge one pair via the CLI (with retries). */
export async function judgePairCli(pair: Pair, a: Article, b: Article, opts: CliJudgeOptions = {}): Promise<{ verdict: Verdict; call: CliCallResult }> {
  const retries = opts.retries ?? 2;
  let last: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const call = await runClaudeCli(JUDGE_SYSTEM_PROMPT, buildJudgePrompt(pair, a, b), opts);
      const verdict = parseVerdict(call.text, pair, opts.recordAs ?? call.model, { a, b });
      return { verdict, call };
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

/** judgePairs equivalent backed by the Claude Code CLI. Returns copies with verdicts; reports cost. */
export async function judgePairsCli(
  pairs: Pair[],
  articles: Article[],
  opts: CliJudgeOptions = {},
): Promise<{ pairs: Pair[]; costUsd: number; model: string; failed: number }> {
  const byId = new Map(articles.map((a) => [a.id, a]));
  const out = pairs.map((p) => ({ ...p }));
  let next = 0;
  let done = 0;
  let costUsd = 0;
  let failed = 0;
  let model = opts.recordAs ?? '';
  opts.onProgress?.(0, out.length);
  const worker = async () => {
    while (next < out.length) {
      const i = next++;
      const p = out[i];
      try {
        const a = byId.get(p.a);
        const b = byId.get(p.b);
        if (!a || !b) throw new Error(`Unknown article in pair ${p.a}/${p.b}`);
        const { verdict, call } = await judgePairCli(p, a, b, opts);
        p.verdict = verdict;
        costUsd += call.costUsd;
        model = model || call.model;
        opts.onResult?.(p, i);
      } catch (e) {
        failed++;
        opts.onError?.(p, e instanceof Error ? e : new Error(String(e)));
      }
      done++;
      opts.onProgress?.(done, out.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 4, out.length || 1)) }, worker));
  return { pairs: out, costUsd, model, failed };
}
