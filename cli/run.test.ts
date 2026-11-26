/** End-to-end runs of the CLI with a network-free embedder and a mocked LLM API. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fakeEmbedder } from '../src/engine/test-fixtures.ts';
import type { Report } from './report.ts';
import { main } from './run.ts';

const SECRET = 'sk-test-DO-NOT-PRINT-1234567890';
let root: string;

const para = (topic: string, extra = '') =>
  `${topic}. ${extra} Open the settings page, choose the right section and follow the steps described here. ` +
  `If something goes wrong, contact support with a screenshot of ${topic.toLowerCase()} so the team can help you quickly.`;

const write = (rel: string, text: string) => {
  const p = path.join(root, rel);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, text);
};

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), 'helplint-run-'));
  write('docs/billing/refunds.md', `# Refund policy\n\n${para('Refunds for annual plans', 'We refund annual plans within 14 days of the charge.')}`);
  write('docs/billing/refund-requests.md', `# Requesting a refund\n\n${para('Refunds for annual plans', 'We refund annual plans within 30 days of the charge.')}`);
  write('docs/account/reset-password.md', `# Reset your password\n\n${para('Password reset emails', 'The reset link in the email is valid for one hour.')}`);
  write('docs/account/change-email.md', `# Change your email address\n\nGo to Profile, type the new address and confirm it from your new inbox. Your login email changes right away.`);
  write('docs/shifts/swap.md', `# Swap a shift with a coworker\n\nOpen the shift, tap Swap, pick a coworker and wait until a manager approves the swap request.`);
  write('docs/node_modules/ignored.md', '# Should never be read');
  // drafts outside the docs folder
  write('drafts/reset-copy.md', `# Forgot your password\n\n${para('Password reset emails', 'The reset link in the email is valid for one hour.')}`);
  write('drafts/brand-new.md', `# Export the audit log\n\nAdministrators can download every sign-in and permission change as a CSV file from Security, Audit log.`);
  write('changed.txt', ['docs/billing/refund-requests.md', 'docs/removed.md', 'README.md', 'src/x.ts', ''].join('\n'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function cli(argv: string[], opts: { env?: Record<string, string>; fetch?: typeof fetch } = {}): Promise<RunResult> {
  let stdout = '';
  let stderr = '';
  const code = await main([...argv, '--model', 'fake/bow', '--cache-dir', path.join(root, '.models')], {
    cwd: root,
    env: { ...opts.env },
    stdout: (s) => void (stdout += s),
    stderr: { write: (s: string) => (stderr += s), isTTY: false },
    stdoutIsTTY: false,
    createEmbedder: async () => fakeEmbedder(64, 'fake/bow'),
    fetch: opts.fetch,
  });
  return { code, stdout, stderr };
}

const json = (r: RunResult) => JSON.parse(r.stdout) as Report;

/** Fake LLM: the two refund articles contradict each other, everything else is merely related. */
function verdictFor(prompt: string) {
  const refunds = prompt.includes('docs/billing/refunds.md') && prompt.includes('docs/billing/refund-requests.md');
  const reset = prompt.includes('reset-password.md') && prompt.includes('reset-copy.md');
  if (refunds)
    return {
      kind: 'conflict',
      confidence: 0.93,
      reason: 'The refund window differs: 14 days vs 30 days.',
      conflicts: [{ a: 'We refund annual plans within 14 days of the charge.', b: 'We refund annual plans within 30 days of the charge.' }],
      keep: null,
    };
  if (reset) return { kind: 'duplicate', confidence: 0.9, reason: 'Same instructions.', conflicts: [], keep: null };
  return { kind: 'related', confidence: 0.6, reason: 'Same area, different question.', conflicts: [], keep: null };
}

function anthropicFetch() {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
    const text = JSON.stringify(verdictFor(body.messages[0].content));
    return new Response(JSON.stringify({ content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 20 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
}

function openaiFetch() {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { messages: { role: string; content: string }[] };
    const content = JSON.stringify(verdictFor(body.messages[1].content));
    return new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
}

describe('helplint scan', () => {
  it('finds the near-copy refund pair with heuristics; JSON report, ignores node_modules', async () => {
    const r = await cli(['scan', 'docs', '--format', 'json']);
    expect(r.code).toBe(0);
    const rep = json(r);
    expect(rep).toMatchObject({ command: 'scan', articles: 5, judge: 'heuristic', embeddingModel: 'fake/bow' });
    expect(rep.groups).toHaveLength(1);
    expect([rep.groups[0].keep.id, ...rep.groups[0].others.map((o) => o.article.id)].sort()).toEqual(['docs/billing/refund-requests.md', 'docs/billing/refunds.md']);
    expect(rep.health).toBeLessThan(100);
    expect(r.stdout).not.toContain('ignored.md');
    expect(r.stderr).toContain('› Embedded 5 articles');
  });

  it('--fail-on duplicate exits 1; --fail-on conflict does not (heuristics found none)', async () => {
    expect((await cli(['scan', 'docs', '--fail-on', 'duplicate'])).code).toBe(1);
    const c = await cli(['scan', 'docs', '--fail-on', 'conflict']);
    expect(c.code).toBe(0);
    expect(c.stderr).toContain('--fail-on conflict without --llm');
  });

  it('--out writes every format by extension and keeps stdout empty', async () => {
    const r = await cli(['scan', 'docs', '--out', 'out/report.md', '--out', 'out/report.json', '--out', 'out/report.txt']);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
    expect(readFileSync(path.join(root, 'out/report.md'), 'utf8')).toContain('## Helplint: docs');
    expect((JSON.parse(readFileSync(path.join(root, 'out/report.json'), 'utf8')) as Report).counts.duplicateGroups).toBe(1);
    expect(readFileSync(path.join(root, 'out/report.txt'), 'utf8')).toContain('HEALTH');
    expect(r.stderr).toMatch(/› 0 conflicts · 1 duplicate group \(1 pairs\) · health \d+\/100/);
  });

  it('--llm anthropic: reviews every candidate pair over HTTP, reports the conflict with quotes, never prints the key', async () => {
    const f = anthropicFetch();
    const r = await cli(['scan', 'docs', '--llm', 'anthropic', '--format', 'json', '--fail-on', 'conflict'], { env: { ANTHROPIC_API_KEY: SECRET }, fetch: f as unknown as typeof fetch });
    expect(r.code).toBe(1);
    expect(f).toHaveBeenCalled();
    const [url, init] = f.mock.calls[0];
    expect(String(url)).toBe('https://api.anthropic.com/v1/messages');
    expect((init!.headers as Record<string, string>)['x-api-key']).toBe(SECRET);
    expect(JSON.parse(String(init!.body)).model).toBe('claude-haiku-5-5');
    const rep = json(r);
    expect(rep.judge).toBe('claude-haiku-5-5');
    expect(rep.counts.conflicts).toBe(1);
    expect(rep.conflicts[0]).toMatchObject({
      model: 'claude-haiku-5-5',
      quotes: [{ a: 'We refund annual plans within 14 days of the charge.', b: 'We refund annual plans within 30 days of the charge.' }],
    });
    expect(rep.counts.duplicates).toBe(0); // the LLM overrode the heuristic "near-copy" verdict
    expect(r.stdout + r.stderr).not.toContain(SECRET);
    expect(r.stderr).toMatch(/LLM review of \d+ pairs? with claude-haiku-5-5/);
  });

  it('--llm without a key: exit 2 naming the variable', async () => {
    const r = await cli(['scan', 'docs', '--llm', 'openai']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('needs the OPENAI_API_KEY environment variable');
  });

  it('redacts keys that the provider echoes back in error messages (OpenAI style)', async () => {
    const masked = `${SECRET.slice(0, 8)}*****${SECRET.slice(-4)}`;
    const f = vi.fn(async () => new Response(JSON.stringify({ error: { message: `Incorrect API key provided: ${masked}. You can find your API key at https://platform.openai.com/account/api-keys.` } }), { status: 401 }));
    const r = await cli(['scan', 'docs', '--llm', 'openai'], { env: { OPENAI_API_KEY: SECRET }, fetch: f as unknown as typeof fetch });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('401: Incorrect API key provided: [redacted]');
    expect(r.stderr).not.toContain(masked);
    expect(r.stderr).not.toContain(SECRET.slice(0, 8));
  });

  it('an API auth error stops the run with exit 2 and no key in the output', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'invalid x-api-key' } }), { status: 401 }));
    const r = await cli(['scan', 'docs', '--llm', 'anthropic'], { env: { ANTHROPIC_API_KEY: SECRET }, fetch: f as unknown as typeof fetch });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('401: invalid x-api-key');
    expect(r.stdout + r.stderr).not.toContain(SECRET);
  });
});

describe('helplint check', () => {
  it('flags a draft that duplicates an existing article, passes a new one', async () => {
    const r = await cli(['check', 'drafts/reset-copy.md', 'drafts/brand-new.md', '--against', 'docs', '--format', 'json', '--fail-on', 'duplicate']);
    expect(r.code).toBe(1);
    const rep = json(r);
    expect(rep.command).toBe('check');
    expect(rep.articles).toBe(5);
    expect(rep.duplicates.map((d) => [d.a.id, d.b.id])).toEqual([['drafts/reset-copy.md', 'docs/account/reset-password.md']]);
    expect(rep.checked?.map((c) => c.article.id)).toEqual(['drafts/brand-new.md', 'drafts/reset-copy.md']);

    const ok = await cli(['check', 'drafts/brand-new.md', '--against', 'docs', '--fail-on', 'any']);
    expect(ok.code).toBe(0);
    expect(ok.stdout).toContain('✓ drafts/brand-new.md');
    expect(ok.stdout).toContain('no overlap');
  });

  it('excludes the checked file itself from the base', async () => {
    const r = await cli(['check', 'docs/account/reset-password.md', '--against', 'docs', '--format', 'json']);
    const rep = json(r);
    expect(rep.articles).toBe(4);
    expect(rep.checked?.[0].closest.map((c) => c.article.id)).not.toContain('docs/account/reset-password.md');
    expect([...rep.duplicates, ...rep.conflicts, ...rep.related].every((f) => f.a.id !== f.b.id)).toBe(true);
  });

  it('--files-from keeps only existing Markdown files inside --against (a changed article vs its near-copy)', async () => {
    const r = await cli(['check', '--files-from', 'changed.txt', '--against', 'docs', '--format', 'json']);
    expect(r.code).toBe(0);
    const rep = json(r);
    expect(rep.checked?.map((c) => c.article.id)).toEqual(['docs/billing/refund-requests.md']);
    expect(rep.duplicates[0]).toMatchObject({ a: { id: 'docs/billing/refund-requests.md' }, b: { id: 'docs/billing/refunds.md' } });
  });

  it('--files-from with a JSON export as the base keeps listed Markdown files from anywhere', async () => {
    write('kb.json', JSON.stringify({ articles: [{ id: 'R1', title: 'Reset your password', body: para('Password reset emails', 'The reset link in the email is valid for one hour.') }, { id: 'E1', title: 'Change email', body: 'Edit it in Profile.' }] }));
    write('list.txt', 'drafts/reset-copy.md\ndrafts/missing.md\n');
    const rep = json(await cli(['check', '--files-from', 'list.txt', '--against', 'kb.json', '--format', 'json']));
    expect(rep.checked?.map((c) => c.article.id)).toEqual(['drafts/reset-copy.md']);
    expect(rep.duplicates.map((d) => d.b.id)).toEqual(['R1']);
  });

  it('nothing to check is not an error', async () => {
    write('none.txt', 'README.md\n');
    const r = await cli(['check', '--files-from', 'none.txt', '--against', 'docs', '--format', 'markdown', '--fail-on', 'any']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('## Helplint: no changed articles to check');
  });

  it('rejects a missing or non-Markdown file', async () => {
    expect((await cli(['check', 'drafts/nope.md', '--against', 'docs'])).stderr).toContain('Not found: drafts/nope.md');
    expect((await cli(['check', 'changed.txt', '--against', 'docs'])).stderr).toContain('Only Markdown files');
  });

  it('--llm openai: the changed refund article contradicts the existing one (quotes oriented to the checked file)', async () => {
    const f = openaiFetch();
    const r = await cli(['check', 'docs/billing/refund-requests.md', '--against', 'docs', '--llm', 'openai', '--format', 'json', '--fail-on', 'conflict'], {
      env: { OPENAI_API_KEY: SECRET },
      fetch: f as unknown as typeof fetch,
    });
    expect(r.code).toBe(1);
    expect(String(f.mock.calls[0][0])).toBe('https://api.openai.com/v1/chat/completions');
    expect((f.mock.calls[0][1]!.headers as Record<string, string>).authorization).toBe(`Bearer ${SECRET}`);
    const rep = json(r);
    expect(rep.judge).toBe('gpt-5-mini');
    expect(rep.conflicts).toHaveLength(1);
    expect(rep.conflicts[0].a.id).toBe('docs/billing/refund-requests.md');
    expect(rep.conflicts[0].quotes?.[0].a).toContain('30 days');
    expect(r.stdout + r.stderr).not.toContain(SECRET);
  });
});

describe('help, version, usage errors', () => {
  it('prints help and version to stdout', async () => {
    let out = '';
    const io = { cwd: root, env: {}, stdout: (s: string) => void (out += s), stderr: { write: () => true } };
    expect(await main(['--help'], io)).toBe(0);
    expect(out).toContain('Usage');
    out = '';
    expect(await main(['--version'], io)).toBe(0);
    expect(out).toMatch(/^\d+\.\d+\.\d+\n$/);
  });
  it('usage errors exit 2', async () => {
    let err = '';
    expect(await main(['scan'], { cwd: root, env: {}, stdout: () => {}, stderr: { write: (s: string) => (err += s) } })).toBe(2);
    expect(err).toContain('Run "helplint --help"');
  });
});
