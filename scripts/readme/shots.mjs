// Real screenshots and a screen recording of the running app (demo help center), for the README.
// Usage: npx vite --port 5181 &  then  LANG_ID=en node scripts/readme/shots.mjs   (writes docs/raw/<lang>/)
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE || 'http://localhost:5181';
const LANG = process.env.LANG_ID || 'en';
const OUT = path.resolve(process.env.OUT || `docs/raw/${LANG}`);
fs.mkdirSync(OUT, { recursive: true });
const W = 1440;
const H = 960;
const locale = { en: 'en-US', ru: 'ru-RU', zh: 'zh-CN' }[LANG];

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const errors = [];

async function page(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2, locale, ...opts });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  await p.addInitScript((lang) => {
    localStorage.setItem('helplint.lang', lang);
    localStorage.setItem('helplint.theme', 'light');
  }, LANG);
  return { ctx, p };
}
const settle = (p, ms = 1500) => p.waitForTimeout(ms);
const shot = (p, name) => p.screenshot({ path: path.join(OUT, `${name}.png`) });
const ready = (p) => p.waitForSelector('.issue', { timeout: 30000 });
const tab = (p, i) => p.locator('.tabs button').nth(i).click();

const cursorScript = () => {
  addEventListener('DOMContentLoaded', () => {
    const c = document.createElement('div');
    c.innerHTML =
      '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l15 11.5-6.4.9 3.7 7.3-2.9 1.4-3.6-7.4L4 20z" fill="#111" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>';
    c.id = 'demo-cursor';
    c.style.cssText = 'position:fixed;left:-40px;top:-40px;z-index:2147483647;pointer-events:none;transform:translate(-3px,-2px)';
    document.body.appendChild(c);
    addEventListener('mousemove', (e) => ((c.style.left = e.clientX + 'px'), (c.style.top = e.clientY + 'px')), true);
  });
};

// Stills.
{
  const { ctx, p } = await page();
  await p.goto(`${BASE}/?lang=${LANG}`);
  await ready(p);
  await settle(p);
  await shot(p, 'hero');
  // The first issue (a contradiction) opened side by side.
  await p.locator('.issue').first().click();
  await settle(p, 700);
  await shot(p, 'compare');
  await p.keyboard.press('Escape');
  // A duplicate group opened.
  const dup = p.locator('.issue:has(.chip.duplicate)').first();
  await dup.click();
  await settle(p, 700);
  await shot(p, 'compare-dup');
  await p.keyboard.press('Escape');
  // Map.
  await tab(p, 1);
  await settle(p, 800);
  await shot(p, 'map');
  // Draft check (example 1 is precomputed in the demo).
  await tab(p, 2);
  await p.locator('.draft .btn.small').first().click();
  await p.locator('.draft .btn.primary').click();
  await p.waitForSelector('.match');
  await settle(p, 500);
  await shot(p, 'draft');
  // How it works.
  await tab(p, 0);
  await p.locator('.topbar .btn.ghost', { hasText: /How|Как|工作/ }).click();
  await settle(p, 600);
  await shot(p, 'how');
  await p.keyboard.press('Escape');
  // Dark.
  await p.locator('.topbar .btn.ghost').filter({ has: p.locator('svg') }).first().click();
  await settle(p, 800);
  await shot(p, 'dark');
  await ctx.close();
}

// Recording: issues → open a contradiction → map → check a draft.
{
  const { ctx, p } = await page({ recordVideo: { dir: OUT, size: { width: W, height: H } } });
  await p.addInitScript(cursorScript);
  const t0 = Date.now();
  const marks = {};
  const mark = (k) => (marks[k] = (Date.now() - t0) / 1000);
  await p.goto(`${BASE}/?lang=${LANG}`);
  await ready(p);
  await settle(p, 800);
  mark('start');
  const move = async (loc) => {
    const b = await loc.boundingBox();
    await p.mouse.move(b.x + b.width / 2, b.y + Math.min(b.height / 2, 30), { steps: 18 });
    await p.waitForTimeout(250);
  };
  const first = p.locator('.issue').first();
  await move(first);
  await first.click();
  await settle(p, 2600);
  await p.keyboard.press('Escape');
  await settle(p, 400);
  const mapTab = p.locator('.tabs button').nth(1);
  await move(mapTab);
  await mapTab.click();
  await settle(p, 900);
  const pts = await p.locator('.map-svg circle').all();
  for (const c of pts.slice(0, 40).filter((_, i) => i % 6 === 0)) {
    const b = await c.boundingBox();
    if (b) await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
    await p.waitForTimeout(120);
  }
  await settle(p, 600);
  const draftTab = p.locator('.tabs button').nth(2);
  await move(draftTab);
  await draftTab.click();
  await settle(p, 600);
  const ex = p.locator('.draft .btn.small').first();
  await move(ex);
  await ex.click();
  await settle(p, 600);
  const go = p.locator('.draft .btn.primary');
  await move(go);
  await go.click();
  await p.waitForSelector('.match');
  await settle(p, 2600);
  mark('end');
  const video = await p.video().path();
  await ctx.close();
  fs.renameSync(video, path.join(OUT, 'tour.webm'));
  fs.writeFileSync(path.join(OUT, 'marks.json'), JSON.stringify(marks, null, 2));
}

await browser.close();
console.log(JSON.stringify({ lang: LANG, errors }));
