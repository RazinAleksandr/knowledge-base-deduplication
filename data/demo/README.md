# Rostermint demo help center
`helpcenter.json` is a synthetic English help center (a `DemoDataset`, see `src/engine/types.ts`) used to demo and evaluate duplicate / contradiction detection.
Rostermint is **entirely fictional** — a shift-scheduling, time-clock and timesheet SaaS for hourly teams. Any resemblance to a real company is coincidental; all URLs use the reserved `.example` domain.
It contains **161 articles** in 9 categories (HTML, Markdown and plain-text bodies, updated 2021–2026) and **9 drafts** for the "check before publishing" feature.
Planted problems with exact ground truth in `truth`: **16 duplicate groups** (14 pairs + 2 triples = 20 duplicate pairs: near-copies, rewrites, cross-category, FAQ-vs-guide).
**12 conflict pairs** (refund window, Pro price, upload limit, data retention, Free seats, API rate limit, browsers, setting location, iOS version, timesheet lock, reset-link validity, desktop app); 6 of them sit inside duplicate groups.
**20 hard negatives** (`related`): same topic, different question — must not be flagged as duplicates. **4 stale** articles are listed in the extra top-level field `stale`.
Drafts: 5 rewrite existing articles (`expected` = their ids), 4 are genuinely new topics (`expected: []`), including near-miss topics.
Validate with `node scripts/validate-demo.mjs` (unique ids, all referenced ids exist, no pair is both duplicate and related, counts summary).
License: CC0 1.0 Universal (public domain dedication) — use it for anything, no attribution required.
