<p align="center">
  <img src="docs/img/banner.jpg" alt="Helplint — find contradictions in your help center before your AI agent does" width="100%">
</p>

<p align="center">
  <b>English</b> · <a href="README.ru.md">Русский</a> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://razinaleksandr.github.io/helplint/"><img src="https://img.shields.io/badge/live%20demo-open-6e56cf?style=flat-square" alt="Live demo"></a>
  <a href="https://github.com/RazinAleksandr/helplint/releases/latest"><img src="https://img.shields.io/github/v/release/RazinAleksandr/helplint?style=flat-square&label=release&color=15131f" alt="release"></a>
  <a href="https://github.com/RazinAleksandr/helplint/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/RazinAleksandr/helplint/ci.yml?branch=main&style=flat-square&label=tests" alt="tests"></a>
  <img src="https://img.shields.io/badge/Zendesk%20%C2%B7%20Intercom%20%C2%B7%20Freshdesk%20%C2%B7%20Markdown-supported-f0750f?style=flat-square" alt="Zendesk · Intercom · Freshdesk · Markdown">
  <img src="https://img.shields.io/badge/runs%20in-your%20browser-1f9d6a?style=flat-square" alt="Runs in your browser">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-22C55E?style=flat-square" alt="MIT"></a>
</p>

<p align="center">
  <b>Your AI support agent is only as good as your help center.</b><br>
  When two articles disagree — a 14-day refund in one, 30 days in another — the bot picks one, and a customer gets the wrong answer.<br>
  Helplint finds contradictions and duplicates across your whole knowledge base, and checks drafts before they go live. On your device.
</p>

<p align="center">
  <a href="https://razinaleksandr.github.io/helplint/"><b>▶ Open the live demo</b></a> &nbsp;·&nbsp; or paste your Zendesk help center URL into it
</p>

<p align="center">
  <img src="docs/img/demo.gif" width="880" alt="A contradiction opened side by side, the knowledge-base map, and a draft checked before publishing">
</p>

---

## Why

- **The agents say it themselves.** Fin's documentation: *“If multiple articles cover a topic differently, Fin may choose inconsistent sources at different times.”* Zendesk: *“Remove any duplicate articles or conflicting information.”* Salesforce: *“your agent can only be as good as the content it retrieves.”*
- **Help centers are behind.** 61 % of service leaders have a backlog of articles to edit, and over a third have no process for revising outdated ones (Gartner, 2024).
- **Money is moving to agents that read help centers.** Salesforce bought Fin for $3.6B (2026); Sierra and Decagon are valued at $15B+ and $4.5B. Every one of them answers from the knowledge base you already have.
- **KCS — the standard practice for support knowledge — calls a duplicate article “a more serious error than an article that is too wordy”** and prescribes *search before you save*. Helplint is that search, automated.

<sub>Sources: Fin, Zendesk and Salesforce help articles; Gartner press release 2024-12-09; Salesforce, TechCrunch and Decagon announcements; KCS v6 Practices Guide. Links in <a href="docs/MARKET.md">docs/MARKET.md</a>.</sub>

## What it does

|  |  |
|---|---|
| ⚔️ **Contradictions, quoted** | Pairs of articles that state different facts — prices, limits, deadlines, where a setting lives — with the conflicting sentences side by side. |
| 🧩 **Duplicate groups** | Articles that answer the same question, grouped, with a suggestion of which one to keep. Tells real duplicates from articles that only share a topic. |
| ✍️ **Check before you publish** | Paste a draft and see whether it already exists under another title. In CI, a GitHub Action does it on every pull request. |
| 🔗 **Any source** | Paste a public **Zendesk** help center URL, or upload an export from Zendesk, Intercom or Freshdesk, a CSV, or a folder of Markdown. |
| 🗺️ **A map of your knowledge** | Every article placed by meaning; duplicates and contradictions drawn as links. |
| 🔒 **Private by default** | Embeddings run in your browser. Article texts go to an LLM only if you start an AI review — with your own Claude or OpenAI key. |
| 📏 **Measured, not promised** | Accuracy on a help center with known problems is published, including the misses: [docs/EVAL.md](docs/EVAL.md). |

## A closer look

| A contradiction, side by side | Duplicates: which one to keep |
| --- | --- |
| ![Contradiction](docs/img/compare.jpg) | ![Duplicate group](docs/img/compare-dup.jpg) |
| **The knowledge-base map** | **Check a draft before publishing** |
| ![Map](docs/img/map.jpg) | ![Draft check](docs/img/draft.jpg) |

## How it works

1. **Read** the help center: a public Zendesk URL (its API allows browser access), or an export. HTML and Markdown are cleaned to text.
2. **Embed on your device.** A small multilingual model runs in the browser (Web Worker, WebGPU or WASM) over titles, full texts and passages.
3. **Find candidate pairs** by cosine similarity on all three levels, plus word overlap to catch copies left in another folder.
4. **Decide (optional).** With your own key, an LLM labels each pair — *conflict, duplicate, similar topic* or *different* — with a reason, the contradicting quotes, and which article to keep.

**Accuracy** on the demo help center (161 articles, 20 duplicate pairs, 12 contradictions, 20 look-alike pairs that are *not* duplicates):

| | Contradictions found | …of which real | Duplicates found | …of which real | Look-alikes called duplicates |
|---|---|---|---|---|---|
| Similarity only, in the browser | 67 % | 62 % | 36 % | 83 % | 0 / 20 |
| + AI review (Claude Haiku 5.5) | **92 %** | **73 %** | **93 %** | **100 %** | **0 / 20** |

<sub>Recall and precision per pair; the review of all 276 candidate pairs cost $0.15. Thresholds were tuned on the same data, so treat these as optimistic.</sub>

Full method, per-pair misses and false alarms: [docs/EVAL.md](docs/EVAL.md).

## Use it

**In the browser** — [open the live demo](https://razinaleksandr.github.io/helplint/), paste your Zendesk help center URL, or drop an export onto the page.

**From the command line** — scan a docs folder, an export or a help center:

```bash
git clone https://github.com/RazinAleksandr/helplint.git && cd helplint && npm install
node cli/helplint.mjs scan ./docs                                   # Markdown folder
node cli/helplint.mjs scan https://help.example.com --format markdown --out report.md
node cli/helplint.mjs check docs/new-article.md --against ./docs --fail-on any
ANTHROPIC_API_KEY=… node cli/helplint.mjs scan ./docs --llm anthropic   # find contradictions too
```

**In CI** — check every pull request that touches your docs ([docs/github-action.md](docs/github-action.md)):

```yaml
- uses: RazinAleksandr/helplint@v1
  with:
    path: docs
    mode: changed      # only the Markdown files changed in this PR
    fail-on: conflict
    comment: true      # one PR comment with the findings, updated on every push
```

**Formats**: Zendesk (`{ articles }`), Intercom (`{ data }`), Freshdesk solutions — flat or the category → folder → solution hierarchy, any JSON array with a title and a body, CSV with a header, Markdown/MDX files (front-matter or first heading as the title).

## How it compares

|  | Helplint | Built into one platform (e.g. Fin Recommendations, Document360) | Duplicate finders (e.g. Guru, ServiceNow) |
|---|---|---|---|
| Contradictions with quotes | ✅ | ✅ | — |
| Works across platforms and Markdown | ✅ | only its own content | only its own content |
| Whole knowledge base, no cap | ✅ | capped (e.g. 20 items a week; 1 scan a month) | capped / thresholds |
| Checks drafts and pull requests | ✅ | partly | — |
| Runs locally, open source | ✅ MIT | — | — |

<sub>As of November 2026, from vendor documentation; details and links in <a href="docs/MARKET.md">docs/MARKET.md</a>.</sub>

## Roadmap

- [ ] Authenticated connectors: private Zendesk, Intercom, Confluence, Notion
- [ ] Scheduled scans and alerts when a new article contradicts an old one
- [ ] A Zendesk app: the draft check inside the editor
- [ ] Contradictions against release notes and product changelogs
- [ ] A public benchmark: how often public help centers contradict themselves

## History

Helplint started in 2025 as a Python service (OpenAI embeddings, Annoy, GPT pair classification) — it is kept in [`legacy/`](legacy). The 2026 rebuild moved it to the browser with local embeddings, added contradiction detection, the draft check, the CLI and the GitHub Action, and still reads the old service's JSON formats.

## License

[MIT](LICENSE) © Aleksandr Razin. The demo help center ([`data/demo/`](data/demo)) is fictional and CC0.
