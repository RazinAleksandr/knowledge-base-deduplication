import { describe, expect, it } from 'vitest';
import { HELP, UsageError, parseCli } from './args.ts';

const run = (argv: string[]) => {
  const r = parseCli(argv);
  if (r.kind !== 'run') throw new Error(`expected run, got ${r.kind}`);
  return r.options;
};

describe('parseCli', () => {
  it('scan with defaults', () => {
    expect(run(['scan', 'docs'])).toMatchObject({
      command: 'scan',
      inputs: ['docs'],
      format: 'text',
      out: [],
      failOn: 'none',
      concurrency: 4,
      threshold: undefined,
      llm: undefined,
      color: undefined,
    });
  });

  it('all scan options, --opt=value and short flags', () => {
    const o = run([
      'scan', 'export.json', '--format=md', '-o', 'r.md', '--out', 'r.json', '-t', '0.9', '--model', 'Xenova/bge-small-en-v1.5',
      '--llm', 'Anthropic', '--llm-model', 'claude-sonnet-5-5', '--max', '50', '--fail-on', 'any', '--concurrency', '8',
      '--link-base', 'https://github.com/o/r/blob/main/', '--cache-dir', '/tmp/m', '--no-color',
    ]);
    expect(o).toMatchObject({
      format: 'markdown',
      out: ['r.md', 'r.json'],
      threshold: 0.9,
      model: 'Xenova/bge-small-en-v1.5',
      llm: 'anthropic',
      llmModel: 'claude-sonnet-5-5',
      max: 50,
      failOn: 'any',
      concurrency: 8,
      linkBase: 'https://github.com/o/r/blob/main/',
      cacheDir: '/tmp/m',
      color: false,
    });
  });

  it('check with files, --against and --files-from', () => {
    expect(run(['check', 'a.md', 'b.mdx', '--against', 'docs'])).toMatchObject({ command: 'check', inputs: ['a.md', 'b.mdx'], against: 'docs' });
    expect(run(['check', '--files-from', '-', '-a', 'docs', '--fail-on', 'conflict'])).toMatchObject({ inputs: [], filesFrom: '-', failOn: 'conflict' });
  });

  it('--llm none means no LLM', () => {
    expect(run(['scan', 'docs', '--llm', 'none']).llm).toBeUndefined();
  });

  it('help and version', () => {
    expect(parseCli([])).toEqual({ kind: 'help', command: undefined });
    expect(parseCli(['--help'])).toEqual({ kind: 'help', command: undefined });
    expect(parseCli(['check', '-h'])).toEqual({ kind: 'help', command: 'check' });
    expect(parseCli(['help', 'scan'])).toEqual({ kind: 'help', command: 'scan' });
    expect(parseCli(['--version'])).toEqual({ kind: 'version' });
    expect(parseCli(['scan', 'docs', '-v'])).toEqual({ kind: 'version' });
    expect(HELP).toContain('helplint check <files...> --against');
  });

  it.each([
    [['lint', 'docs'], /Unknown command "lint"/],
    [['scan'], /scan needs a source/],
    [['scan', 'a', 'b'], /exactly one source/],
    [['scan', 'docs', '--against', 'x'], /belong to "check"/],
    [['check', 'a.md'], /needs --against/],
    [['check', '--against', 'docs'], /needs files to check/],
    [['scan', 'docs', '--threshold', '0'], /--threshold must be/],
    [['scan', 'docs', '--threshold', '1.5'], /--threshold must be/],
    [['scan', 'docs', '--threshold', 'abc'], /--threshold must be/],
    [['scan', 'docs', '--max', '2.5'], /--max must be an integer/],
    [['scan', 'docs', '--format', 'html'], /--format must be/],
    [['scan', 'docs', '--fail-on', 'warning'], /--fail-on must be one of conflict, duplicate, any, none/],
    [['scan', 'docs', '--llm', 'gemini'], /--llm must be one of anthropic, openai, none/],
    [['scan', 'docs', '--llm-model', 'x'], /--llm-model needs --llm/],
    [['scan', 'docs', '--bogus'], /Unknown option '--bogus'/],
    [['scan', 'docs', '--out'], /argument missing|requires a value|--out/i],
  ])('rejects %j', (argv, msg) => {
    expect(() => parseCli(argv)).toThrow(UsageError);
    expect(() => parseCli(argv)).toThrow(msg);
  });
});
