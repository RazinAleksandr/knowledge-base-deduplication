/** Command-line parsing for `helplint` (node:util parseArgs + validation). No I/O here. */
import { parseArgs } from 'node:util';

export type Command = 'scan' | 'check';
export type Format = 'text' | 'json' | 'markdown';
export type FailOn = 'conflict' | 'duplicate' | 'any' | 'none';
export type LlmProvider = 'anthropic' | 'openai';

export interface CliOptions {
  command: Command;
  /** scan: [source]; check: the files to check (may be empty when --files-from is used) */
  inputs: string[];
  /** check: the knowledge base to check against */
  against?: string;
  /** check: read more file paths from this file ('-' = stdin), one per line */
  filesFrom?: string;
  format: Format;
  /** write the report here instead of stdout; format from the extension (.json, .md, .txt), else --format */
  out: string[];
  threshold?: number;
  /** embedding model id */
  model?: string;
  llm?: LlmProvider;
  llmModel?: string;
  max?: number;
  failOn: FailOn;
  cacheDir?: string;
  /** prefix for relative article paths in Markdown links (e.g. https://github.com/o/r/blob/<sha>/) */
  linkBase?: string;
  /** parallel LLM requests */
  concurrency: number;
  /** undefined = auto (TTY, NO_COLOR, FORCE_COLOR) */
  color?: boolean;
}

export type Parsed = { kind: 'help'; command?: Command } | { kind: 'version' } | { kind: 'run'; options: CliOptions };

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

const COMMANDS: Command[] = ['scan', 'check'];
const FORMATS: Record<string, Format> = { text: 'text', json: 'json', markdown: 'markdown', md: 'markdown' };
const FAIL_ON: FailOn[] = ['conflict', 'duplicate', 'any', 'none'];

export const HELP = `helplint — find duplicate and contradicting articles in a knowledge base or docs folder

Usage
  helplint scan <folder|file.json|file.csv|zendesk-url> [options]
  helplint check <files...> --against <folder|file> [options]
  helplint --help | --version

Commands
  scan    Audit a whole knowledge base: a folder of Markdown/MDX (recursive; node_modules and
          dot-folders are skipped), a JSON/CSV export, or a public Zendesk help-center URL.
  check   Check new or changed Markdown articles against the rest of the knowledge base
          (the checked files themselves are excluded from it). This is what CI runs on a PR.

Options
  -f, --format <text|json|markdown>  report format (default: text)
  -o, --out <file>                   write the report to a file instead of stdout; repeatable;
                                     .json/.md/.txt pick the format, otherwise --format
  -t, --threshold <0..1>             similarity threshold (default: calibrated for the model)
  -m, --model <id>                   embedding model (default: Xenova/multilingual-e5-small)
      --llm <anthropic|openai|none>  LLM review of candidate pairs: tells duplicates, conflicts and
                                     related articles apart. Key from ANTHROPIC_API_KEY / OPENAI_API_KEY
      --llm-model <id>               LLM model (default: claude-haiku-5-5 / gpt-5-mini)
      --concurrency <n>              parallel LLM requests (default: 4)
      --max <n>                      use at most n articles (scan source / check base)
      --fail-on <conflict|duplicate|any|none>
                                     exit with code 1 when such findings exist (default: none)
  -a, --against <path>               check: the knowledge base to compare with
      --files-from <file|->          check: more paths, one per line (e.g. git diff --name-only);
                                     only Markdown files that exist inside --against are kept
      --link-base <url>              Markdown report: prefix for relative article paths
      --cache-dir <dir>              model cache (default: $HELPLINT_CACHE_DIR or <helplint>/.cache/models)
      --color / --no-color           force or disable colors (default: auto)
  -h, --help                         show this help
  -v, --version                      show the version

Exit codes: 0 = ok, 1 = findings matched --fail-on, 2 = usage or runtime error.
Progress goes to stderr, the report to stdout (or --out files).

Examples
  helplint scan docs
  helplint scan export.json --llm anthropic --format markdown --out report.md
  helplint scan https://support.example.com/hc/en-us --max 300
  helplint check docs/billing/refunds.md --against docs --fail-on duplicate
  git diff --name-only origin/main... | helplint check --files-from - --against docs --fail-on any
`;

function num(name: string, raw: string | undefined, opts: { int?: boolean; min: number; max: number; minExclusive?: boolean }): number | undefined {
  if (raw === undefined) return undefined;
  const v = Number(raw);
  const bad =
    raw.trim() === '' ||
    !Number.isFinite(v) ||
    (opts.int && !Number.isInteger(v)) ||
    (opts.minExclusive ? v <= opts.min : v < opts.min) ||
    v > opts.max;
  if (bad) {
    const range = opts.int ? `an integer from ${opts.min} to ${opts.max}` : `a number above ${opts.min} and at most ${opts.max}`;
    throw new UsageError(`--${name} must be ${range} (got "${raw}")`);
  }
  return v;
}

function oneOf<T extends string>(name: string, raw: string | undefined, allowed: readonly T[]): T | undefined {
  if (raw === undefined) return undefined;
  const v = raw.toLowerCase() as T;
  if (!allowed.includes(v)) throw new UsageError(`--${name} must be one of ${allowed.join(', ')} (got "${raw}")`);
  return v;
}

export function parseCli(argv: string[]): Parsed {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      allowNegative: true,
      strict: true,
      options: {
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
        format: { type: 'string', short: 'f' },
        out: { type: 'string', short: 'o', multiple: true },
        threshold: { type: 'string', short: 't' },
        model: { type: 'string', short: 'm' },
        llm: { type: 'string' },
        'llm-model': { type: 'string' },
        concurrency: { type: 'string' },
        max: { type: 'string' },
        'fail-on': { type: 'string' },
        against: { type: 'string', short: 'a' },
        'files-from': { type: 'string' },
        'link-base': { type: 'string' },
        'cache-dir': { type: 'string' },
        color: { type: 'boolean' },
      },
    });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const { values: v, positionals } = parsed;
  const [first, ...rest] = positionals;

  if (v.version) return { kind: 'version' };
  if (first === 'help') return { kind: 'help', command: COMMANDS.find((c) => c === rest[0]) };
  if (v.help || first === undefined) return { kind: 'help', command: COMMANDS.find((c) => c === first) };
  if (!COMMANDS.includes(first as Command)) throw new UsageError(`Unknown command "${first}". Use "scan" or "check".`);
  const command = first as Command;

  const format = v.format === undefined ? 'text' : FORMATS[v.format.toLowerCase()];
  if (!format) throw new UsageError(`--format must be text, json or markdown (got "${v.format}")`);
  const llmRaw = oneOf('llm', v.llm, ['anthropic', 'openai', 'none'] as const);
  const llm = llmRaw === 'none' ? undefined : llmRaw;
  if (v['llm-model'] !== undefined && !llm) throw new UsageError('--llm-model needs --llm anthropic or --llm openai');

  const options: CliOptions = {
    command,
    inputs: rest,
    against: v.against,
    filesFrom: v['files-from'],
    format,
    out: v.out ?? [],
    threshold: num('threshold', v.threshold, { min: 0, max: 1, minExclusive: true }),
    model: v.model,
    llm,
    llmModel: v['llm-model'],
    max: num('max', v.max, { int: true, min: 1, max: 1_000_000 }),
    failOn: oneOf('fail-on', v['fail-on'], FAIL_ON) ?? 'none',
    cacheDir: v['cache-dir'],
    linkBase: v['link-base'],
    concurrency: num('concurrency', v.concurrency, { int: true, min: 1, max: 32 }) ?? 4,
    color: v.color,
  };

  if (command === 'scan') {
    if (options.against !== undefined || options.filesFrom !== undefined) throw new UsageError('--against and --files-from belong to "check"');
    if (rest.length !== 1) throw new UsageError(rest.length ? 'scan takes exactly one source' : 'scan needs a source: a folder, a JSON/CSV file or a Zendesk URL');
  } else {
    if (!options.against) throw new UsageError('check needs --against <folder|file>: the knowledge base to compare with');
    if (!rest.length && options.filesFrom === undefined) throw new UsageError('check needs files to check (or --files-from <file>)');
  }
  return { kind: 'run', options };
}
