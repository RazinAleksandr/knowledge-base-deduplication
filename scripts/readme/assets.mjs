// Turn raw captures from shots.mjs into README images: JPEG screenshots, the tour GIF and a banner.
// Usage: node scripts/readme/assets.mjs [en ru zh]   (reads docs/raw/<lang>/, writes docs/img/). Needs ffmpeg.
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const IMG = path.join(ROOT, 'docs/img');
fs.mkdirSync(IMG, { recursive: true });
const langs = process.argv.slice(2).length ? process.argv.slice(2) : ['en', 'ru', 'zh'];
const ff = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: 'inherit' });

const TEXT = {
  en: {
    tagline: 'Find contradictions in your help center before your AI agent does.',
    sub: 'AI support agents answer from your knowledge base. When two articles disagree — 14 vs 30 days, $6 vs $7 — the bot picks one. Helplint finds contradictions and duplicates across the whole help center, on your device.',
    chips: ['Zendesk · Intercom · Freshdesk · Markdown', 'Runs in your browser', 'Open source'],
  },
  ru: {
    tagline: 'Найдите противоречия в базе знаний раньше, чем их найдёт ваш ИИ-агент.',
    sub: 'ИИ-агенты поддержки отвечают по вашей базе знаний. Если две статьи расходятся — 14 или 30 дней, $6 или $7, — бот выберет любую. Helplint находит противоречия и дубликаты во всей базе прямо на вашем устройстве.',
    chips: ['Zendesk · Intercom · Freshdesk · Markdown', 'Работает в браузере', 'Открытый код'],
  },
  zh: {
    tagline: '在 AI 客服之前，<br>找出帮助中心里的矛盾。',
    sub: 'AI 客服依据你的知识库作答。两篇文章说法不一——14 天还是 30 天、$6 还是 $7——机器人就会随便选一个。Helplint 在你的设备上找出整个帮助中心里的矛盾与重复。',
    chips: ['Zendesk · Intercom · Freshdesk · Markdown', '浏览器内运行', '开源'],
  },
};

function bannerHtml(lang, shot) {
  const t = TEXT[lang];
  return `<!doctype html><html><head><meta charset="utf-8"><style>
* { box-sizing: border-box; margin: 0; }
body { width: 1280px; height: 600px; overflow: hidden; position: relative; color: #e6ecf5;
  font-family: 'Inter', -apple-system, 'SF Pro Display', 'PingFang SC', sans-serif;
  background: radial-gradient(900px 600px at 15% 10%, #2a1f5c 0%, #0d0c14 62%); }
.grid { position: absolute; inset: 0; opacity: .35;
  background-image: linear-gradient(#262335 1px, transparent 1px), linear-gradient(90deg, #262335 1px, transparent 1px);
  background-size: 32px 32px; mask-image: linear-gradient(90deg, #000 0%, transparent 60%); }
.left { position: absolute; left: 60px; top: 0; bottom: 0; width: 450px; display: flex; flex-direction: column; justify-content: center; }
.brand { display: flex; align-items: center; gap: 12px; font-size: 26px; font-weight: 700; letter-spacing: -.4px; }
h1 { margin-top: 22px; font-size: ${lang === 'zh' ? 40 : lang === 'ru' ? 32 : 36}px; line-height: 1.12; letter-spacing: -1.2px; font-weight: 720; }
h1 em { font-style: normal; color: #b3a3ff; }
.sub { margin-top: 16px; font-size: ${lang === 'zh' ? 16 : 14.5}px; line-height: 1.5; color: #b1adc8; }
.chips { margin-top: 24px; display: flex; flex-wrap: wrap; gap: 8px; }
.chip { font-size: 13px; padding: 6px 11px; border-radius: 999px; border: 1px solid #34304a; color: #dcd8ee; background: rgb(255 255 255 / .03); }
.win { position: absolute; left: 540px; top: 58px; width: 820px; height: 570px; border-radius: 12px; overflow: hidden;
  background: #fff url('${shot}') no-repeat; background-size: 1440px 960px; background-position: -310px -57px;
  box-shadow: 0 0 0 1px rgb(255 255 255 / .1), 0 40px 80px -20px rgb(0 0 0 / .7); }
</style></head><body><div class="grid"></div>
<div class="left">
  <div class="brand"><svg width="40" height="40" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#6e56cf"/><rect x="6.5" y="8" width="12" height="15" rx="2.2" fill="none" stroke="#d9d1ff" stroke-width="1.8"/><rect x="12.5" y="10" width="12" height="15" rx="2.2" fill="#fff"/><path d="M15.3 17.6l2.3 2.3 4.3-4.6" fill="none" stroke="#6e56cf" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>Helplint</div>
  <h1>${t.tagline}</h1>
  <div class="sub">${t.sub}</div>
  <div class="chips">${t.chips.map((c) => `<span class="chip">${c}</span>`).join('')}</div>
</div>
<div class="win"></div>
</body></html>`;
}

function gif(dir, out) {
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'marks.json'), 'utf8'));
  const a = Math.max(0, m.start - 0.2);
  const graph = [
    `[0:v]trim=start=${a}:end=${m.end},setpts=PTS-STARTPTS[v]`,
    `[v]fps=10,scale=960:-1:flags=lanczos,split[x][y]`,
    `[x]palettegen=max_colors=96:stats_mode=diff[p]`,
    `[y][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`,
  ].join(';');
  ff('-i', path.join(dir, 'tour.webm'), '-filter_complex', graph, '-loop', '0', out);
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
for (const lang of langs) {
  const dir = path.join(ROOT, 'docs/raw', lang);
  const sfx = lang === 'en' ? '' : `-${lang}`;
  for (const name of ['hero', 'compare', 'compare-dup', 'map', 'draft', 'how', 'dark']) {
    ff('-i', path.join(dir, `${name}.png`), '-vf', 'scale=2400:-1:flags=lanczos', '-q:v', '4', path.join(IMG, `${name}${sfx}.jpg`));
  }
  gif(dir, path.join(IMG, `demo${sfx}.gif`));

  const html = path.join(dir, 'banner.html');
  fs.writeFileSync(html, bannerHtml(lang, `file://${path.join(dir, 'hero.png')}`));
  const page = await browser.newPage({ viewport: { width: 1280, height: 600 }, deviceScaleFactor: 2 });
  await page.goto(`file://${html}`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  const png = path.join(dir, 'banner.png');
  await page.screenshot({ path: png });
  await page.close();
  ff('-i', png, '-q:v', '3', path.join(IMG, `banner${sfx}.jpg`));
  console.log(`assets ready: ${lang}`);
}
await browser.close();
