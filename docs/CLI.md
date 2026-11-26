# Helplint CLI

`helplint` finds duplicate and contradicting articles in a knowledge base or a docs folder, on your machine.
Embeddings run locally (transformers.js, no API key). An optional LLM review (Anthropic or OpenAI, your key) tells
duplicates, conflicts and merely related articles apart.

- `helplint scan`: audits a whole knowledge base.
- `helplint check`: checks new or changed articles against the rest of the knowledge base. CI runs this on pull requests (see [github-action.md](github-action.md)).

## Install and run

Requires Node.js 22.6 or newer (22.18+ recommended). The CLI is TypeScript that Node runs directly, so there is no build step.

```bash
git clone https://github.com/RazinAleksandr/helplint && cd helplint
npm ci --omit=dev            # runtime dependencies only
node cli/helplint.mjs --help # or: npm run helplint -- --help
npm link                     # optional: puts `helplint` on your PATH
```

The first run downloads the embedding model (about 135 MB for the default `Xenova/multilingual-e5-small`) into
`<helplint>/.cache/models`. Later runs load it from there. Set `HELPLINT_CACHE_DIR` or pass `--cache-dir` to put the cache somewhere else.

## Commands

### `helplint scan <source>`

`<source>` can be:

| Source | Example | Notes |
|---|---|---|
| Folder of Markdown / MDX | `docs` | Searched recursively for `.md`, `.mdx` and `.markdown` files. `node_modules` and dot-folders (`.git`, `.github`, …) are skipped. The title comes from front matter `title:` or the first `# heading`. The article id is the path relative to the current directory. |
| JSON export | `export.json` | Zendesk (`{articles}`), Intercom (`{data}`), Freshdesk, the demo format, or any array of objects with a title and a body-like field |
| CSV / TSV export | `articles.csv` | Needs columns such as `title` and `body`. The delimiter is detected. |
| Public Zendesk help center | `https://support.example.com/hc/en-us` | Read through the public Help Center API. Drafts are skipped. |

What `scan` does:

1. It embeds every article at several levels (title, body, passages and sentences).
2. It finds candidate pairs above the similarity threshold.
3. Heuristics call near-copies and very close bodies **duplicates**. They also flag a **conflict** when nearly the same sentence states different numbers, for example "14 days" vs "30 days". Everything else is **related**: same topic, different question, not counted.
4. `--llm anthropic|openai` sends every candidate pair to the LLM, which gives the final verdict and quotes the contradicting sentences.
5. Duplicate pairs are merged into groups with a suggested article to **keep**: the one the LLM voted for, otherwise the newest, otherwise the longest.
6. The **health score** is computed as `100 × (1 − (redundant articles + 2 × conflicts) / articles)`.

### `helplint check <files...> --against <source>`

This command checks Markdown/MDX files against a knowledge base (any `scan` source). The checked files are removed from the base, so a changed article is never compared with itself. They are compared with every other article and with each other.

For every checked file, the report lists:

- **conflicts**: the same fact stated differently, with quotes,
- **duplicates**: articles that already cover it. A pair is a duplicate when the heuristics call it a near-copy, or when the calibrated "is this already covered?" draft check matches.
- **related** articles (not counted),
- otherwise the closest existing article.

Files can be given as arguments or with `--files-from <file>` (one path per line, `-` = stdin), which suits the output of
`git diff --name-only`. Entries from `--files-from` are kept only if they are Markdown, still exist and, when `--against` is a folder, are inside it. Explicit arguments must exist and be Markdown.

## Options

| Option | Default | |
|---|---|---|
| `-f, --format text\|json\|markdown` | `text` | Report format on stdout |
| `-o, --out <file>` | | Write the report to a file instead of stdout. Repeatable. `.json`, `.md` and `.txt` choose the format; any other extension uses `--format`. |
| `-t, --threshold <0..1>` | calibrated | Cosine threshold. `scan` uses it for every level of the pair search, `check` also uses it as the draft-match threshold. |
| `-m, --model <id>` | `Xenova/multilingual-e5-small` | Embedding model. Calibrated choices: `Xenova/multilingual-e5-small` (100+ languages), `Xenova/bge-small-en-v1.5`, `Xenova/all-MiniLM-L6-v2`. Other transformers.js feature-extraction models work with fallback thresholds. |
| `--llm anthropic\|openai\|none` | `none` | LLM review. The key comes from `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` and is never printed. |
| `--llm-model <id>` | `claude-haiku-5-5` / `gpt-5-mini` | |
| `--concurrency <n>` | `4` | Parallel LLM requests (retries with backoff on 429/5xx) |
| `--max <n>` | | Use only the first n articles of the source (`scan`) or of the base (`check`) |
| `--fail-on conflict\|duplicate\|any\|none` | `none` | Exit with code 1 when findings of that kind exist |
| `-a, --against <source>` | | `check`: the knowledge base |
| `--files-from <file\|->` | | `check`: more paths, one per line |
| `--link-base <url>` | | Markdown report: prefix for relative article paths, e.g. `https://github.com/org/repo/blob/main/` |
| `--cache-dir <dir>` | `$HELPLINT_CACHE_DIR` or `<helplint>/.cache/models` | Model cache |
| `--color` / `--no-color` | auto | Colors are on when stdout is a terminal. `NO_COLOR` and `FORCE_COLOR` are respected. |
| `-h, --help`, `-v, --version` | | |

Progress (model loading, embedding, LLM review) goes to **stderr**. The report goes to **stdout**, or to the `--out` files.

Exit codes: `0` ok · `1` findings matched `--fail-on` · `2` usage or runtime error (bad path, missing API key, API auth error).

## Examples

```bash
# Audit a docs folder
helplint scan docs

# A help-center export with the LLM review, Markdown report into a file
ANTHROPIC_API_KEY=... helplint scan export.json --llm anthropic --out report.md

# A public Zendesk help center, first 300 articles, JSON for scripts
helplint scan https://support.example.com/hc/en-us --max 300 --format json > report.json

# Before publishing: is this draft already covered, or does it contradict something?
helplint check drafts/new-refund-policy.md --against docs --fail-on any

# What CI does: everything changed on this branch, all formats in one run
git diff --name-only --diff-filter=d origin/main... \
  | helplint check --files-from - --against docs --fail-on conflict \
      --out report.md --out report.json --out report.txt
```

### Sample output: `helplint scan data/demo/helpcenter.json` (161 articles, heuristics only, abridged)

```text
› Loaded 161 articles from data/demo/helpcenter.json
› Loading model Xenova/multilingual-e5-small from …/.cache/models
› Embedded 161 articles (6.5s)
› 277 candidate pairs
Helplint scan · Rostermint (161 articles)
source data/demo/helpcenter.json · embeddings Xenova/multilingual-e5-small · verdicts heuristic (no LLM) · threshold calibrated

CONFLICTS  13
  2. KB-1012  I can't log in — I forgot my password
     KB-1144  Reset your password  similarity 0.97
     A: “The link stays valid for 24 hours, and you can only use it once.”
     B: “The link is valid for 60 minutes and can only be used once.”
     why Nearly the same sentence states different numbers.
  …
DUPLICATES  8 groups · 8 pairs
  1. keep  KB-1100  Clock in and out from a web browser
     merge KB-1006  Clocking in and out on the web  similarity 0.99 · 26% same wording
     why   The article bodies are almost the same in meaning (cosine 0.99).
  …
RELATED  256 pairs (same topic, different question — not counted; listed in --format json)

HEALTH  79/100 · 161 articles · 8 duplicate groups · 13 conflicts
```

### Sample output: `helplint check`

```text
✗ drafts/getting-a-refund.md  Getting your money back for an annual plan
    CONFLICT  KB-1123  Can I get a refund?  similarity 0.96 · 7% same wording
              this:  “If you pay yearly, you can ask for a full refund within 30 days of being charged.”
              other: “Annual plans: If you request a refund within 14 days of being charged, we'll refund the full amount.”
              Nearly the same sentence states different numbers.
    DUPLICATE KB-1140  Refund policy and how to request a refund  similarity 0.97 · 19% same wording
              The article bodies are almost the same in meaning (cosine 0.97).
    related   KB-1056  Cancel your subscription  0.93

RESULT  1 of 1 article overlap existing ones · 1 conflict · 1 duplicate
```

## JSON report

`--format json` (or `--out report.json`) returns the whole report:

```jsonc
{
  "tool": "helplint", "version": "1.0.0", "command": "scan",        // or "check"
  "source": "docs", "name": "docs", "articles": 161,
  "embeddingModel": "Xenova/multilingual-e5-small", "judge": "heuristic", // or the LLM model id
  "threshold": "calibrated",
  "counts": { "conflicts": 13, "duplicates": 8, "duplicateGroups": 8, "related": 256 },
  "health": 79,                                                        // scan only
  "conflicts":  [{ "kind": "conflict", "a": {"id","title","url"}, "b": {…}, "similarity": 0.97, "lexical": 0.1,
                   "confidence": 0.5, "reason": "…", "model": "heuristic", "quotes": [{ "a": "…", "b": "…" }] }],
  "duplicates": [/* same shape, may carry "keep" */],
  "groups":     [{ "keep": {…}, "others": [{ "article": {…}, "similarity": 0.99, "lexical": 0.26 }], "reason": "…" }],
  "related":    [/* same shape as conflicts */],
  "checked":    [{ "article": {…}, "closest": [{ "article": {…}, "similarity": 0.9, "match": false }] }], // check only
  "notes": ["…"]
}
```

In `check` reports, side `a` of every finding is the checked file.

## Limitations

- Without `--llm`, conflicts are found only when nearly the same sentence states different numbers. Templated content such as incident reports or release notes with different dates can produce false conflicts. Run the LLM review, or raise `--threshold`, when that happens.
- `check` without an LLM treats a calibrated draft match as "already covered", so pages on neighbouring topics can sometimes be reported as duplicates. `--llm` removes most of these.
- Every run embeds the whole knowledge base. That takes about 7 s for 160 articles on a laptop CPU, and the time grows linearly. No index is cached between runs.
- Node refuses to strip TypeScript types inside `node_modules`. Run the CLI from a clone (or `npm link`) rather than installing it as a dependency or with `npx` from a registry.
