import { useSyncExternalStore } from 'react';

export type Lang = 'en' | 'ru' | 'zh';
export const LANGS: { id: Lang; title: string }[] = [
  { id: 'en', title: 'EN' },
  { id: 'ru', title: 'RU' },
  { id: 'zh', title: '中文' },
];

const KEY = 'helplint.lang';
const isLang = (v: unknown): v is Lang => v === 'en' || v === 'ru' || v === 'zh';

const browser = typeof window !== 'undefined';

function initial(): Lang {
  if (!browser) return 'en'; // tests run in node
  const q = new URLSearchParams(location.search).get('lang');
  if (isLang(q)) return q;
  try {
    const v = localStorage.getItem(KEY);
    if (isLang(v)) return v;
  } catch {
    /* storage blocked */
  }
  const n = (navigator.language || 'en').toLowerCase();
  return n.startsWith('ru') ? 'ru' : n.startsWith('zh') ? 'zh' : 'en';
}

let lang: Lang = initial();
const listeners = new Set<() => void>();
if (browser) document.documentElement.lang = lang === 'zh' ? 'zh-CN' : lang;

export function setLang(next: Lang) {
  lang = next;
  document.documentElement.lang = next === 'zh' ? 'zh-CN' : next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    /* storage blocked */
  }
  listeners.forEach((l) => l());
}

/** Re-render the calling component when the language changes. */
export function useLang(): Lang {
  return useSyncExternalStore(
    (cb) => (listeners.add(cb), () => listeners.delete(cb)),
    () => lang,
  );
}

export const currentLang = () => lang;

/** t('Water held', 'Воды в трубе', '积水量') */
export const t = (en: string, ru: string, zh: string) => (lang === 'ru' ? ru : lang === 'zh' ? zh : en);

export function fmt(n: number, digits = 0): string {
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString(lang === 'zh' ? 'zh-CN' : lang, { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

/** Volumes and other magnitudes: fewer decimals for bigger numbers. */
export const fmtAuto = (n: number) => fmt(n, Math.abs(n) >= 100 ? 0 : Math.abs(n) >= 10 ? 1 : 2);
