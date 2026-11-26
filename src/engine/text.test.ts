import { describe, expect, it } from 'vitest';
import { chunkText, cleanText, decodeEntities, jaccard, lexicalSimilarity, shingles, words } from './text.ts';

describe('cleanText — HTML', () => {
  it('strips tags, keeps paragraphs, drops script/style/comments', () => {
    const html =
      '<h1>Title</h1><p>First <b>bold</b> para.</p><script>alert(1)</script><style>p{color:red}</style><!-- note --><p>Second<br>line</p>';
    expect(cleanText(html)).toBe('Title\n\nFirst bold para.\n\nSecond\nline');
  });
  it('turns list items and table cells into separate words', () => {
    expect(cleanText('<ul><li>One</li><li>Two</li></ul>')).toBe('One\nTwo');
    expect(cleanText('<table><tr><td>a</td><td>b</td></tr></table>')).toBe('a b');
  });
  it('keeps image alt text and link text', () => {
    expect(cleanText('<p>See <a href="https://x.y">the guide</a> <img src="a.png" alt="screenshot"></p>')).toBe('See the guide screenshot');
  });
});

describe('cleanText — entities & unicode', () => {
  it('decodes named, decimal and hex entities', () => {
    expect(decodeEntities('a &amp; b &lt;c&gt; &quot;d&quot; &#169; &#x1F600; &mdash; &unknown;')).toBe('a & b <c> "d" © 😀 — &unknown;');
    expect(cleanText('<p>Fish &amp; Chips&nbsp;&nbsp;today</p>')).toBe('Fish & Chips today');
  });
  it('NFKC-normalises and removes zero-width characters', () => {
    expect(cleanText('ｆｕｌｌ​width﻿ ﬁle')).toBe('fullwidth file');
    expect(cleanText('Café')).toBe('Café');
  });
  it('collapses whitespace but keeps paragraph breaks', () => {
    expect(cleanText('  a   b\t c \n\n\n\n  d  \n e ')).toBe('a b c\n\nd\ne');
    expect(cleanText('')).toBe('');
  });
});

describe('cleanText — Markdown', () => {
  it('removes headings, emphasis, links, images, lists, quotes', () => {
    const md = [
      '# Reset password',
      '',
      'Click **Settings** then *Security* or __Account__.',
      '',
      '- step [one](https://a.b/c_(d))',
      '* step two',
      '1. numbered',
      '> quoted',
      '![diagram](img.png)',
      '---',
    ].join('\n');
    expect(cleanText(md)).toBe('Reset password\n\nClick Settings then Security or Account.\n\nstep one\nstep two\nnumbered\nquoted\ndiagram');
  });
  it('keeps code content and snake_case identifiers', () => {
    expect(cleanText('Use `api_key` and\n\n```bash\ncurl -X POST\n```\n')).toBe('Use api_key and\n\ncurl -X POST');
    expect(cleanText('set my_var_name to _true_')).toBe('set my_var_name to true');
  });
  it('flattens Markdown tables', () => {
    expect(cleanText('| Plan | Price |\n|---|---|\n| Pro | $10 |')).toBe('Plan Price\nPro $10');
  });
});

describe('chunkText', () => {
  it('returns short text as one chunk and empty text as none', () => {
    expect(chunkText('Hello world.')).toEqual(['Hello world.']);
    expect(chunkText('   ')).toEqual([]);
  });

  it('splits on paragraphs first and respects the size limit', () => {
    const paras = Array.from({ length: 8 }, (_, i) => `Paragraph ${i} ` + 'word '.repeat(30).trim() + '.');
    const text = paras.join('\n\n');
    const chunks = chunkText(text, 400, 50);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(400 * 1.25);
    // every paragraph start survives in some chunk
    for (let i = 0; i < 8; i++) expect(chunks.some((c) => c.includes(`Paragraph ${i} `))).toBe(true);
  });

  it('falls back to sentences, then words, and overlaps consecutive chunks', () => {
    const sentences = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} talks about invoices.`);
    const chunks = chunkText(sentences.join(' '), 200, 50);
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(250);
    for (let i = 1; i < chunks.length; i++) {
      const prevTail = chunks[i - 1].slice(-60);
      const overlapWords = words(prevTail).filter((w) => words(chunks[i].slice(0, 80)).includes(w));
      expect(overlapWords.length).toBeGreaterThan(0);
    }
    expect(chunks[0].startsWith('Sentence number 0')).toBe(true);
  });

  it('hard-cuts text without separators', () => {
    const chunks = chunkText('x'.repeat(1000), 300, 0);
    expect(chunks.every((c) => c.length <= 300 * 1.25)).toBe(true);
    expect(chunks.join('').length).toBe(1000);
  });

  it('merges a tiny tail into the previous chunk', () => {
    const text = 'a'.repeat(390) + '\n\nThanks!';
    expect(chunkText(text, 400, 50)).toHaveLength(1);
  });
});

describe('lexical overlap', () => {
  it('tokenises unicode words', () => {
    expect(words('Сброс пароля: шаг 2, Ünïcode!')).toEqual(['сброс', 'пароля', 'шаг', '2', 'ünïcode']);
  });
  it('jaccard of shingles: identical 1, disjoint 0, partial in between', () => {
    const a = shingles('the quick brown fox jumps over the lazy dog');
    expect(jaccard(a, shingles('The quick brown fox jumps over the lazy dog!'))).toBe(1);
    expect(jaccard(a, shingles('completely different words here today'))).toBe(0);
    const p = jaccard(a, shingles('the quick brown fox sleeps under the lazy dog'));
    expect(p).toBeGreaterThan(0);
    expect(p).toBeLessThan(1);
    expect(jaccard(new Set(), new Set())).toBe(0);
  });
  it('lexicalSimilarity cleans markup first', () => {
    expect(lexicalSimilarity('<p>Reset your <b>password</b> now</p>', 'Reset your **password** now')).toBe(1);
  });
});

describe('facts', () => {
  it('extracts number-bearing sentences and list items', async () => {
    const { extractFacts, sentences, numberSignature } = await import('./text.ts');
    const body = cleanText('## Free\n\n- Up to **10 active members**\n- 1 location\n\nThe link is valid for 24 hours. Contact support if it expires.');
    expect(sentences(body)).toEqual(['Free', 'Up to 10 active members', '1 location', 'The link is valid for 24 hours.', 'Contact support if it expires.']);
    expect(extractFacts(body)).toEqual(['Up to 10 active members', 'The link is valid for 24 hours.']);
    expect(numberSignature('Up to 1,000 members for $7.50, 14 days')).toBe('1000 14 7.50');
    expect(numberSignature('iOS 14 or later')).not.toBe(numberSignature('iOS 16 or later'));
    expect(numberSignature('no numbers')).toBe('');
  });
});
