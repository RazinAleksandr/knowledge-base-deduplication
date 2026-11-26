# Helplint GitHub Action

On every pull request, the action checks the docs that changed against the rest of your docs. It flags articles that
duplicate existing ones or contradict them. It then writes a report to the job summary, keeps one pull-request comment up to date and can fail the check.

Embeddings run on the runner, with no API key needed. An optional LLM review (Anthropic or OpenAI) adds a real
contradiction check.

## Quick start

Create `.github/workflows/helplint.yml`:

```yaml
name: Docs check

on:
  pull_request:
    paths: ['docs/**']

permissions:
  contents: read
  pull-requests: write   # for the PR comment; `read` is enough with comment: false

jobs:
  helplint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: RazinAleksandr/helplint@v1
        with:
          path: docs
          fail-on: conflict
```

With the LLM review, which finds contradictions in wording and not only in numbers:

```yaml
      - uses: RazinAleksandr/helplint@v1
        with:
          path: docs
          llm: anthropic                       # or openai
          api-key: ${{ secrets.ANTHROPIC_API_KEY }}
          fail-on: any
```

The key can also come from the step's environment: `env: { ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }} }`.
It is masked in logs and never printed. Only candidate pairs are sent to the LLM: the changed article plus its closest
matches, so a typical PR costs a fraction of a cent with `claude-haiku-5-5`.

A nightly full audit of the whole knowledge base, without failing and without comments:

```yaml
on:
  schedule: [{ cron: '0 6 * * 1' }]
  workflow_dispatch:

jobs:
  audit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: RazinAleksandr/helplint@v1
        id: helplint
        with:
          path: docs
          mode: all
          fail-on: none
          comment: false
      - run: echo "${{ steps.helplint.outputs.conflicts }} conflicts, ${{ steps.helplint.outputs.duplicates }} duplicates"
      - uses: actions/upload-artifact@v4
        with:
          name: helplint-report
          path: ${{ steps.helplint.outputs.report-json }}
```

## Inputs

| Input | Default | |
|---|---|---|
| `path` | `docs` | Docs folder (Markdown/MDX, recursive; `node_modules` and dot-folders are skipped) or a JSON/CSV export, relative to the repository root |
| `mode` | `changed` | `changed`: only Markdown files changed in the pull request, checked against the rest of `path`. `all`: full scan. Outside pull requests, `changed` falls back to `all`. |
| `fail-on` | `conflict` | `conflict`, `duplicate`, `any` or `none` |
| `llm` | `none` | `none`, `anthropic` or `openai` |
| `llm-model` | | Default: `claude-haiku-5-5` / `gpt-5-mini` |
| `api-key` | | LLM API key (use a secret). `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` in the step env also work. |
| `threshold` | calibrated | Similarity threshold, 0..1 |
| `model` | `Xenova/multilingual-e5-small` | Embedding model, cached between runs with `actions/cache`, keyed by this id |
| `comment` | `true` | Post the Markdown report as a PR comment, updating the previous Helplint comment instead of adding a new one |
| `github-token` | `${{ github.token }}` | Used to list the PR files and to comment |

## Outputs

| Output | |
|---|---|
| `conflicts` | Number of conflicting pairs |
| `duplicates` | Number of duplicate pairs |
| `report` | Path to the Markdown report |
| `report-json` | Path to the JSON report (format in [CLI.md](CLI.md#json-report)) |

## What it does

1. **Set up Node 22** and run `npm ci --omit=dev` in the action folder. This installs transformers.js and the ONNX runtime, and takes about 20–40 s on a fresh runner.
2. **Restore the model cache.** The embedding model (about 135 MB) is downloaded on the first run only and is restored from `actions/cache` afterwards.
3. **List the changed files** (`mode: changed`) through the API (`GET /repos/{repo}/pulls/{n}/files`, removed files excluded). If the API call fails, the action falls back to `git diff` against the base commit. The default `actions/checkout` depth is enough.
4. **Run the CLI.** Mode `changed` runs `helplint check --files-from <changed> --against <path>`, which keeps only Markdown files inside `path` and checks them against everything else in `path` (and each other). Mode `all` runs `helplint scan <path>`.
5. **Report.**
   - The text report goes to the log and the Markdown report goes to the **job summary**.
   - With `comment: true`, a single PR comment is created or updated. It is found by the hidden marker `<!-- helplint-report -->`. No comment is created while there is nothing to report, but an existing one is updated, so it shows when the problems are fixed.
   - Article links in the comment point to the files at the PR's head commit.
6. **Fail** the job when the findings match `fail-on`. The failure comes after the summary and the comment, so you still see why it failed.

## Notes and limitations

- Without `llm`, conflicts are found only when nearly the same sentence states different numbers. With the default `fail-on: conflict` and no LLM, the action prints a notice saying so.
- Templated pages (incident reports, release notes) with different dates or versions can show up as heuristic conflicts. Point `path` at the actual help articles, or use the LLM review.
- A heuristic duplicate in `check` means "already covered": the changed article is very close in meaning to an existing one. The LLM review makes the final call when it is enabled.
- Pull requests from forks get a read-only `GITHUB_TOKEN`, and secrets are not available to them. The check still runs and the summary is written, but the comment step only logs a warning. Without a key the action warns and runs without the LLM review.
- The action changes the job's Node version to 22 (through `actions/setup-node`).
