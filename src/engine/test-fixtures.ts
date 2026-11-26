/** Test helpers: a deterministic, network-free embedder and a tiny help center. */
import type { Embedder } from './embed.ts';
import type { Article, KnowledgeBase } from './types.ts';
import { words } from './text.ts';

/** Signed feature-hashing bag-of-words embedder (L2-normalised). Same words → same vector. */
export function fakeEmbedder(dim = 64, id = 'fake/bow'): Embedder & { calls: number; texts: number } {
  const e = {
    id,
    dim,
    calls: 0,
    texts: 0,
    async embed(texts: string[], onProgress?: (d: number, t: number) => void) {
      e.calls++;
      e.texts += texts.length;
      const out = texts.map((t) => {
        const v = new Float32Array(dim);
        for (const w of words(t)) {
          let h = 2166136261;
          for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 16777619);
          h >>>= 0;
          v[h % dim] += h & 0x100 ? 1 : -1;
        }
        let n = 0;
        for (const x of v) n += x * x;
        if (n > 0) for (let i = 0; i < dim; i++) v[i] /= Math.sqrt(n);
        return v;
      });
      onProgress?.(texts.length, texts.length);
      return out;
    },
  };
  return e;
}

const long = (topic: string) =>
  Array.from({ length: 6 }, (_, i) => `Paragraph ${i + 1} about ${topic}. It explains step ${i + 1} in detail so the body is long enough to be split into several chunks by the chunker.`).join('\n\n');

export const fixtureArticles: Article[] = [
  {
    id: 'a1',
    title: 'How to reset your password',
    body: '<p>Go to <b>Settings &gt; Security</b> and click <i>Reset password</i>.</p><p>We email you a link that is valid for 24 hours.</p>',
    updatedAt: '2024-01-10',
  },
  {
    id: 'a2',
    title: 'Reset your password',
    body: '## Reset password\n\nGo to **Settings > Security** and click *Reset password*. We email you a link that is valid for 24 hours.',
    updatedAt: '2025-03-01',
  },
  { id: 'a3', title: 'Change the email address on your account', body: 'Open Profile, edit the email field and confirm the change from the new inbox.' },
  { id: 'a4', title: 'Export invoices', body: long('exporting invoices as PDF files') },
  { id: 'a5', title: 'Download invoices', body: long('exporting invoices as PDF files') + '\n\nExtra note about CSV.' },
  { id: 'a6', title: 'Empty article', body: '' },
];

export const fixtureKb: KnowledgeBase = { name: 'Fixture', source: 'test', articles: fixtureArticles };
