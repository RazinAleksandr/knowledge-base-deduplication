# Why Helplint exists — market notes

Research snapshot, November 2026. Every claim links to its source; vendor numbers are vendor claims.

## The problem, in the vendors' words
- **Fin (Intercom):** “If multiple articles cover a topic differently, Fin may choose inconsistent sources at different times.” and “Consolidate overlapping or contradictory articles, it's better to have one definitive version per topic.” — [fin.ai help](https://fin.ai/help/en/articles/13976177-how-to-improve-ai-generated-answers-and-ensure-consistency)
- **Zendesk:** “Remove any duplicate articles or conflicting information.” — [support.zendesk.com](https://support.zendesk.com/hc/en-us/articles/4408845739162)
- **Salesforce:** “your agent can only be as good as the content it retrieves”, listing “Clash: Does it contradict other content, such as two articles with different steps for the same task?” — [salesforce.com/blog](https://www.salesforce.com/blog/?p=158349)
- **Decagon:** adding documents over time introduces “conflicting policies, outdated product details, and redundant information” — “knowledge-base rot”. — [decagon.ai](https://decagon.ai/resources/ai-chatbot-challenges)
- **KCS v6:** “a duplicate article is a more serious error than an article that is too wordy”; “search before you save”. — [KCS Practices Guide](https://library.serviceinnovation.org/KCS/KCS_v6/KCS_v6_Practices_Guide/030/030/030/010)

## Size of the shift
- Salesforce acquired Fin for ~$3.6B (signed 2026-06-15, closed 2026-09-10). — [press release](https://www.salesforce.com/news/press-releases/2026/09/10/salesforce-completes-acquisition-of-fin/)
- Sierra: $950M at $15B+ (2026-05). — [TechCrunch](https://techcrunch.com/2026/05/04/sierra-raises-950m-as-the-race-to-own-enterprise-ai-gets-serious) · Decagon: $250M Series D at $4.5B (2026-01). — [Decagon](https://decagon.ai/resources/series-d-announcement)
- AI agents are priced per answer: Fin $0.99 per outcome, Zendesk $1.50–2.00 per resolution — a contradiction repeated across hundreds of conversations costs real money. — [Intercom pricing](https://www.intercom.com/pricing) · [Zendesk pricing](https://www.zendesk.com/pricing/)
- Gartner: 61 % of service leaders have a backlog of articles to edit; over a third have no formal process for revising outdated ones. — [Gartner, 2024-12-09](https://www.gartner.com/en/newsroom/press-releases/2024-12-09-gartner-survey-reveals-85-percent-of-customer-service-leaders-will-explore-or-pilot-customer-facing-conversational-genai-in-2025)
- Knowledge bases are large and change weekly: support.zendesk.com has 4,688 English articles; Intercom updates ~90 articles a week. — [Intercom](https://www.intercom.com/help/en/articles/11782981-mastering-knowledge-management-for-great-ai-support)

## Who else does this
| Product | What it finds | Limits |
|---|---|---|
| [Fin Recommendations](https://fin.ai/help/en/articles/13975989-use-ai-powered-content-recommendations-to-improve-fin) | contradictions, duplicates, gaps | Intercom content only; weekly; up to ~20 items; Pro add-on from $100/month |
| [Document360 Knowledge Pulse](https://docs.document360.com/docs/content-ambiguity-check) | contradictions (shipped 2026-11-23), duplicates | Document360 only; 1 manual scan a month; premium add-on |
| [Bloomfire](https://bloomfire.com/platform/content-reliability/), [Shelf](https://shelf.io/products) | duplicates, conflicts, outdated content | enterprise sales |
| [Zendesk admin copilot](https://support.zendesk.com/hc/en-us/articles/10799529609498) | conflicting information, driven by tickets | Professional plan and up; no exhaustive audit |
| [Guru](https://www.getguru.com/features/duplicate-detection), [ServiceNow](https://www.servicenow.com/docs/r/zS6yb8e~gR8BPjeviYdV9g/9gnuvly~gM3TeNuh7kEY2A) | duplicates only | weekly / ≥2,000 articles |
| Free LLM audit skills ([kb-ai-audit](https://github.com/mihelimited/kb-ai-audit), [help-center-audit](https://github.com/andrewrdyer1/help-center-audit)) | contradictions, near-duplicates | run inside Claude Code or ChatGPT; no UI, no draft or CI check |

**Where Helplint is different:** one index across platforms and Markdown; the whole knowledge base with no cap; contradictions checked on drafts and in pull requests (there was no semantic duplicate or contradiction GitHub Action); embeddings on your device; MIT-licensed; accuracy published with its failures.

## Honest risks
- Platforms are absorbing the feature (Fin, Document360, Zendesk). Helplint's answer: cross-platform, workflow (draft and CI checks), accuracy you can verify.
- Contradiction detection is hard — the best system in CLAIRE (EMNLP 2025) reaches 75 % AUROC on Wikipedia. Local embeddings find candidates; deciding contradictions needs an LLM, and false positives cost trust. — [arXiv 2509.23233](https://arxiv.org/abs/2509.23233)
- A public-URL scan cannot see private articles; authenticated connectors are on the roadmap.
