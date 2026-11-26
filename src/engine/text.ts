/**
 * Text utilities: HTML/Markdown → plain text, chunking, lexical overlap.
 * Pure string code (no DOM) so it runs in the browser, in a Web Worker and in Node.
 */

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
  mdash: '—', ndash: '–', hellip: '…', laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”', sbquo: '‚', bdquo: '„', bull: '•', middot: '·', copy: '©', reg: '®',
  trade: '™', times: '×', divide: '÷', euro: '€', pound: '£', yen: '¥', cent: '¢', deg: '°',
  para: '¶', sect: '§', shy: '', zwj: '', zwnj: '', larr: '←', rarr: '→', uarr: '↑', darr: '↓',
  harr: '↔', rArr: '⇒', plusmn: '±', frac12: '½', frac14: '¼', frac34: '¾', minus: '−',
  le: '≤', ge: '≥', ne: '≠', check: '✓', iexcl: '¡', iquest: '¿',
};

/** Decode HTML entities: named (common set), decimal `&#123;` and hex `&#x1F600;`. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#\d+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return m;
      try {
        return String.fromCodePoint(code);
      } catch {
        return m;
      }
    }
    const v = NAMED_ENTITIES[body] ?? NAMED_ENTITIES[body.toLowerCase()];
    return v ?? m;
  });
}

const BLOCK_TAGS =
  'p|div|section|article|header|footer|aside|main|nav|h[1-6]|ul|ol|dl|table|thead|tbody|tfoot|blockquote|pre|figure|figcaption|details|summary|hr|form|fieldset';

function stripHtml(s: string): string {
  return (
    s
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript|template|svg|iframe|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
      // autolinks <https://…> are Markdown, keep the URL
      .replace(/<((?:https?|mailto):[^>\s]+)>/gi, '$1')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<(li|tr|dt|dd)\b[^>]*>/gi, '\n')
      .replace(/<(td|th)\b[^>]*>/gi, ' ')
      .replace(new RegExp(`</?(?:${BLOCK_TAGS})\\b[^>]*>`, 'gi'), '\n\n')
      .replace(/<img\b[^>]*\balt\s*=\s*"([^"]*)"[^>]*>/gi, ' $1 ')
      .replace(/<\/?[a-zA-Z][^>]*>/g, '')
  );
}

function stripMarkdown(s: string): string {
  return (
    s
      // fenced code: keep the code, drop the fences / language tag
      .replace(/^[ \t]*(```|~~~)[^\n]*\n([\s\S]*?)^[ \t]*\1[ \t]*$/gm, '$2')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1') // images → alt text
      .replace(/\[([^\]]+)\]\((?:[^()]|\([^)]*\))*\)/g, '$1') // links → text
      .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1') // reference links
      .replace(/^[ \t]*\[[^\]]+\]:\s*\S+.*$/gm, '') // link definitions
      .replace(/^[ \t]{0,3}#{1,6}[ \t]+(.*?)[ \t#]*$/gm, '$1') // ATX headings
      .replace(/^[ \t]*(=+|-+)[ \t]*$/gm, '') // setext underline / horizontal rule
      .replace(/^[ \t]*(\*[ \t]*){3,}$/gm, '')
      .replace(/^[ \t]*>[ \t]?/gm, '') // blockquotes
      .replace(/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*(\n|$)/gm, '') // table separator rows
      .replace(/^[ \t]*[-*+][ \t]+(\[[ xX]\][ \t]+)?/gm, '') // bullets / task lists
      .replace(/^[ \t]*\d{1,3}[.)][ \t]+/gm, '') // ordered lists
      .replace(/`{1,3}([^`\n]+)`{1,3}/g, '$1') // inline code
      .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2') // bold
      .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?!\w)/g, '$1$2') // italic *x*
      .replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?!\w)/g, '$1$2') // italic _x_ (not snake_case)
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '$1') // strikethrough
      .replace(/[ \t]*\|[ \t]*/g, (m, offset: number, str: string) => {
        // table pipes → spaces (only on lines that look like table rows)
        const lineStart = str.lastIndexOf('\n', offset) + 1;
        const lineEnd = str.indexOf('\n', offset);
        const line = str.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
        return (line.match(/\|/g)?.length ?? 0) >= 2 ? ' ' : m;
      })
  );
}

/**
 * HTML / Markdown / plain text → clean plain text.
 * - tags, comments, scripts and styles removed; block elements become paragraph breaks
 * - Markdown syntax removed (headings, emphasis, links → link text, images → alt, lists, tables, code fences)
 * - HTML entities decoded, Unicode NFKC-normalised, zero-width chars removed, NBSP → space
 * - whitespace collapsed: runs of spaces → one space, lines trimmed, ≥ 2 newlines → one blank line
 *   (paragraph breaks are kept on purpose so `chunkText` can split on them)
 */
export function cleanText(raw: string): string {
  if (!raw) return '';
  let s = String(raw).replace(/\r\n?/g, '\n');
  if (/<\/?[a-zA-Z][^>]*>|<!--/.test(s)) s = stripHtml(s);
  s = decodeEntities(s);
  s = stripMarkdown(s);
  s = s.normalize('NFKC');
  s = s.replace(/[​-‍⁠﻿­]/g, '').replace(/[   ]/g, ' ');
  s = s
    .replace(/[ \t\f\v]+/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return s;
}

// ---------------------------------------------------------------- chunking

const SENTENCE_END = /(?<=[.!?…。！？])\s+/;

/** Split keeping the separator attached to the left piece, so pieces concatenate back to `text`. */
function splitKeep(text: string, sep: RegExp | string): string[] {
  const out: string[] = [];
  if (typeof sep === 'string') {
    let start = 0;
    let i = text.indexOf(sep, start);
    while (i !== -1) {
      out.push(text.slice(start, i + sep.length));
      start = i + sep.length;
      i = text.indexOf(sep, start);
    }
    out.push(text.slice(start));
  } else {
    const re = new RegExp(sep.source, sep.flags.includes('g') ? sep.flags : sep.flags + 'g');
    let start = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      out.push(text.slice(start, m.index + m[0].length));
      start = m.index + m[0].length;
    }
    out.push(text.slice(start));
  }
  return out.filter((p) => p.length > 0);
}

const SEPARATORS: (RegExp | string)[] = ['\n\n', '\n', SENTENCE_END, ' '];

function atomize(text: string, size: number, level = 0): string[] {
  if (text.length <= size) return [text];
  for (let k = level; k < SEPARATORS.length; k++) {
    const parts = splitKeep(text, SEPARATORS[k]);
    if (parts.length > 1) return parts.flatMap((p) => (p.length <= size ? [p] : atomize(p, size, k + 1)));
  }
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

/** Trailing words of `s` up to `n` characters (word-aligned). */
function tailWords(s: string, n: number): string {
  if (n <= 0) return '';
  const t = s.slice(-n);
  const sp = t.search(/\s/);
  return sp === -1 ? '' : t.slice(sp);
}

/**
 * Split text into chunks of ≤ `size` characters (LangChain-style recursive splitter):
 * tries paragraph breaks, then line breaks, then sentence ends, then spaces, then hard cuts.
 * Consecutive chunks overlap by up to `overlap` characters (whole pieces / words).
 * A very short tail (< size/4) is merged into the previous chunk so boilerplate one-liners
 * ("Still need help? Contact us.") do not become stand-alone chunks.
 */
export function chunkText(text: string, size = 400, overlap = 50): string[] {
  const src = (text ?? '').trim();
  if (!src) return [];
  if (size < 20) size = 20;
  overlap = Math.max(0, Math.min(overlap, Math.floor(size / 2)));
  if (src.length <= size) return [src];

  const atoms = atomize(src, size);
  const chunks: string[] = [];
  let cur: string[] = [];
  let curLen = 0;
  for (const atom of atoms) {
    if (curLen + atom.length > size && cur.length > 0) {
      chunks.push(cur.join(''));
      // carry whole trailing pieces that fit into the overlap, else trailing words
      const carry: string[] = [];
      let carryLen = 0;
      for (let i = cur.length - 1; i >= 0; i--) {
        if (carryLen + cur[i].length > overlap) break;
        carry.unshift(cur[i]);
        carryLen += cur[i].length;
      }
      if (carry.length === 0) {
        const t = tailWords(cur[cur.length - 1], overlap);
        if (t.trim()) carry.push(t.trimStart() + (/\s$/.test(t) ? '' : ' '));
      }
      cur = carry;
      curLen = carry.reduce((a, c) => a + c.length, 0);
      if (curLen + atom.length > size) {
        cur = [];
        curLen = 0;
      }
    }
    cur.push(atom);
    curLen += atom.length;
  }
  if (cur.length) chunks.push(cur.join(''));

  const trimmed = chunks.map((c) => c.replace(/\s+$/g, '').replace(/^\s+/g, '')).filter((c) => c.length > 0);
  if (trimmed.length >= 2) {
    const last = trimmed[trimmed.length - 1];
    if (last.length < size / 4) {
      const prev = trimmed[trimmed.length - 2];
      // the tail may already be (partly) contained in the previous chunk because of the overlap
      trimmed.splice(trimmed.length - 2, 2, prev.endsWith(last) ? prev : `${prev} ${last}`);
    }
  }
  return trimmed;
}

// ---------------------------------------------------------------- facts

/** Sentences / list items of cleaned text (split on line breaks and sentence ends). */
export function sentences(text: string): string[] {
  return text
    .split(/\n+|(?<=[.!?。！？])\s+(?=[\p{Lu}\p{N}"“«(])/u)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * "Facts": sentences that state a number — limits, prices, durations, versions, sizes.
 * Contradictions in help centers are mostly about these, and they often sit in articles that are
 * otherwise about different things (a troubleshooting page vs the plan comparison), so they get their own level.
 */
export function extractFacts(cleanBody: string, minLength = 15, maxLength = 300): string[] {
  return sentences(cleanBody).filter((s) => s.length >= minLength && /\p{N}/u.test(s)).map((s) => (s.length > maxLength ? s.slice(0, maxLength) : s));
}

/** Normalised set of numbers in a string ("1,000" → "1000", "2.5" stays), sorted and joined. */
export function numberSignature(s: string): string {
  const nums = (s.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => (/^\d{1,3}(,\d{3})+$/.test(n) ? n.replace(/,/g, '') : n.replace(',', '.')));
  return [...new Set(nums)].sort().join(' ');
}

// ---------------------------------------------------------------- lexical overlap

/** Lower-cased word tokens (Unicode letters and digits). */
export function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Hashed word k-shingles (k = 3 by default; falls back to fewer words for very short texts). */
export function shingles(text: string, k = 3): Set<number> {
  const w = words(text);
  const out = new Set<number>();
  if (w.length === 0) return out;
  const kk = Math.min(k, w.length);
  for (let i = 0; i + kk <= w.length; i++) out.add(fnv1a(w.slice(i, i + kk).join(' ')));
  return out;
}

/** Jaccard similarity |A∩B| / |A∪B| (0 when both are empty). */
export function jaccard(a: Set<number>, b: Set<number>): number {
  if (a.size === 0 && b.size === 0) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let inter = 0;
  for (const x of small) if (large.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/** Word-shingle Jaccard of two raw texts (cleaned first). */
export function lexicalSimilarity(a: string, b: string, k = 3): number {
  return jaccard(shingles(cleanText(a), k), shingles(cleanText(b), k));
}
