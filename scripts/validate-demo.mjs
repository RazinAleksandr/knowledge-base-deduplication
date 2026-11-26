#!/usr/bin/env node
/**
 * Sanity checks for the demo help center (no dependencies).
 *
 *   node scripts/validate-demo.mjs [path/to/helpcenter.json]
 *
 * Checks: shape of the DemoDataset, unique ids, every id referenced by truth / drafts / stale exists,
 * no pair is both a duplicate and a hard negative (related), and prints a summary.
 * Exits with code 1 if any error is found; warnings don't fail the run.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.resolve(ROOT, process.argv[2] ?? 'data/demo/helpcenter.json');

const errors = [];
const warnings = [];
const err = (m) => errors.push(m);
const warn = (m) => warnings.push(m);
const key = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const isStr = (x) => typeof x === 'string' && x.length > 0;

let ds;
try {
  ds = JSON.parse(readFileSync(FILE, 'utf8'));
} catch (e) {
  console.error(`cannot read ${FILE}: ${e.message}`);
  process.exit(1);
}

// ---- shape
for (const f of ['company', 'description']) if (!isStr(ds[f])) err(`missing or empty top-level "${f}"`);
if (!Array.isArray(ds.articles)) err('"articles" must be an array');
if (!ds.truth || typeof ds.truth !== 'object') err('missing "truth"');
const articles = ds.articles ?? [];
const truth = { duplicates: [], conflicts: [], related: [], ...(ds.truth ?? {}) };
const drafts = ds.drafts ?? [];
const stale = ds.stale ?? [];

// ---- articles
const ids = new Set();
const words = (s) => s.replace(/<[^>]+>/g, ' ').split(/\s+/).filter((w) => /\w/.test(w)).length;
const wc = [];
for (const [i, a] of articles.entries()) {
  const where = a?.id ?? `articles[${i}]`;
  if (!isStr(a?.id)) { err(`${where}: missing id`); continue; }
  if (ids.has(a.id)) err(`duplicate article id ${a.id}`);
  ids.add(a.id);
  if (!isStr(a.title)) err(`${where}: missing title`);
  if (!isStr(a.body)) { err(`${where}: missing body`); continue; }
  for (const f of ['category', 'folder', 'url', 'updatedAt', 'locale'])
    if (a[f] !== undefined && typeof a[f] !== 'string') err(`${where}: "${f}" must be a string`);
  if (a.updatedAt && Number.isNaN(Date.parse(a.updatedAt))) err(`${where}: updatedAt is not an ISO date (${a.updatedAt})`);
  if (a.url && !a.url.includes(`/articles/${a.id}-`)) warn(`${where}: url doesn't contain "/articles/${a.id}-"`);
  const n = words(a.body);
  wc.push(n);
  if (n < 80 || n > 350) warn(`${where}: body has ${n} words (expected 80–350)`);
}
const titles = new Map();
for (const a of articles) {
  const t = a.title?.trim().toLowerCase();
  if (t && titles.has(t)) warn(`identical titles: ${titles.get(t)} and ${a.id}`);
  else if (t) titles.set(t, a.id);
}

const mustExist = (id, ctx) => {
  if (!ids.has(id)) err(`${ctx}: unknown article id "${id}"`);
};

// ---- duplicates
const dupPairs = new Set();
const inGroup = new Map();
for (const [gi, g] of truth.duplicates.entries()) {
  const ctx = `truth.duplicates[${gi}]`;
  if (!Array.isArray(g) || g.length < 2) { err(`${ctx}: a group needs at least 2 ids`); continue; }
  if (new Set(g).size !== g.length) err(`${ctx}: repeated id inside the group`);
  for (const id of g) {
    mustExist(id, ctx);
    if (inGroup.has(id) && inGroup.get(id) !== gi) err(`${id} is in duplicate groups ${inGroup.get(id)} and ${gi} (merge them)`);
    inGroup.set(id, gi);
  }
  for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) dupPairs.add(key(g[i], g[j]));
}

// ---- conflicts
const confPairs = new Set();
for (const [i, c] of truth.conflicts.entries()) {
  const ctx = `truth.conflicts[${i}]`;
  mustExist(c?.a, ctx);
  mustExist(c?.b, ctx);
  if (c?.a === c?.b) err(`${ctx}: a and b are the same article`);
  if (!isStr(c?.about)) err(`${ctx}: empty "about"`);
  const k = key(c?.a, c?.b);
  if (confPairs.has(k)) err(`${ctx}: conflict pair listed twice (${k})`);
  confPairs.add(k);
}

// ---- related (hard negatives)
const relPairs = new Set();
for (const [i, r] of truth.related.entries()) {
  const ctx = `truth.related[${i}]`;
  if (!Array.isArray(r) || r.length !== 2) { err(`${ctx}: must be a pair [a, b]`); continue; }
  const [a, b] = r;
  mustExist(a, ctx);
  mustExist(b, ctx);
  if (a === b) err(`${ctx}: a and b are the same article`);
  const k = key(a, b);
  if (relPairs.has(k)) err(`${ctx}: related pair listed twice (${k})`);
  relPairs.add(k);
  if (dupPairs.has(k)) err(`${ctx}: pair ${k} is both a duplicate and related`);
}

// ---- drafts
const draftIds = new Set();
for (const [i, d] of drafts.entries()) {
  const ctx = `drafts[${i}]${d?.id ? ` (${d.id})` : ''}`;
  if (!isStr(d?.id)) err(`${ctx}: missing id`);
  else if (draftIds.has(d.id) || ids.has(d.id)) err(`${ctx}: id is not unique`);
  draftIds.add(d?.id);
  if (!isStr(d?.title)) err(`${ctx}: missing title`);
  if (!isStr(d?.body)) err(`${ctx}: missing body`);
  if (!Array.isArray(d?.expected)) err(`${ctx}: "expected" must be an array`);
  else for (const id of d.expected) mustExist(id, ctx);
}

// ---- stale (optional extra field)
if (!Array.isArray(stale)) err('"stale" must be an array of ids');
else for (const id of stale) mustExist(id, 'stale');

// ---- summary
const conflictInDup = [...confPairs].filter((k) => dupPairs.has(k)).length;
const relAlsoConflict = [...relPairs].filter((k) => confPairs.has(k)).length;
const sizes = truth.duplicates.map((g) => g.length);
const cats = {};
for (const a of articles) cats[a.category ?? '(none)'] = (cats[a.category ?? '(none)'] ?? 0) + 1;
const years = {};
for (const a of articles) if (a.updatedAt) years[a.updatedAt.slice(0, 4)] = (years[a.updatedAt.slice(0, 4)] ?? 0) + 1;
const withExp = drafts.filter((d) => d.expected?.length).length;

console.log(`${path.relative(ROOT, FILE)} — ${ds.company}`);
console.log(`articles      ${articles.length} (words min ${Math.min(...wc)}, max ${Math.max(...wc)}, avg ${Math.round(wc.reduce((s, x) => s + x, 0) / (wc.length || 1))})`);
console.log(`categories    ${Object.keys(cats).length}: ${Object.entries(cats).map(([c, n]) => `${c} ${n}`).join(', ')}`);
console.log(`updatedAt     ${Object.entries(years).sort().map(([y, n]) => `${y}:${n}`).join(' ')}`);
console.log(`duplicates    ${truth.duplicates.length} groups (sizes ${[2, 3, 4].map((s) => `${s}×${sizes.filter((x) => x === s).length}`).join(' ')}), ${dupPairs.size} pairs`);
console.log(`conflicts     ${truth.conflicts.length} pairs (${conflictInDup} inside a duplicate group, ${truth.conflicts.length - conflictInDup} across different questions)`);
console.log(`related       ${truth.related.length} hard-negative pairs${relAlsoConflict ? ` (${relAlsoConflict} also conflicts)` : ''}`);
console.log(`stale         ${Array.isArray(stale) ? stale.length : 0} articles`);
console.log(`drafts        ${drafts.length} (${withExp} duplicate existing articles, ${drafts.length - withExp} new)`);
for (const w of warnings) console.log(`WARN  ${w}`);
for (const e of errors) console.log(`ERROR ${e}`);
console.log(errors.length ? `\n${errors.length} error(s), ${warnings.length} warning(s)` : `\nOK — 0 errors, ${warnings.length} warning(s)`);
process.exit(errors.length ? 1 : 0);
