import type { PairKind } from '../engine/types.ts';
import { t } from '../i18n.ts';

/** Two overlapping pages with a check mark. */
export function Logo({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="#6e56cf" />
      <rect x="6.5" y="8" width="12" height="15" rx="2.2" fill="none" stroke="#d9d1ff" strokeWidth="1.8" />
      <rect x="12.5" y="10" width="12" height="15" rx="2.2" fill="#fff" />
      <path d="M15.3 17.6l2.3 2.3 4.3-4.6" fill="none" stroke="#6e56cf" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export const kindLabel = (k: PairKind) =>
  ({
    conflict: t('Conflict', 'Противоречие', '矛盾'),
    duplicate: t('Duplicate', 'Дубликат', '重复'),
    related: t('Similar topic', 'Похожая тема', '主题相近'),
    distinct: t('Different', 'Разные', '不同'),
  })[k];

export function Chip({ kind, n }: { kind: PairKind; n?: number }) {
  return (
    <span className={`chip ${kind}`}>
      <i />
      {kindLabel(kind)}
      {n && n > 2 ? ` · ${n}` : ''}
    </span>
  );
}

/** Health score ring, 0–100. */
export function Ring({ score, size = 64 }: { score: number; size?: number }) {
  const r = size / 2 - 5;
  const c = 2 * Math.PI * r;
  const color = score >= 85 ? 'var(--ok)' : score >= 65 ? 'var(--dup)' : 'var(--conflict)';
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--line)" strokeWidth="6" />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={color}
        strokeWidth="6"
        strokeLinecap="round"
        strokeDasharray={`${(c * Math.max(0, Math.min(100, score))) / 100} ${c}`}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
      <text x="50%" y="53%" textAnchor="middle" dominantBaseline="middle" fontSize={size * 0.3} fontWeight="700" fill="var(--ink)">
        {Math.round(score)}
      </text>
    </svg>
  );
}

const icon = (d: string) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);
export const UploadIcon = () => icon('M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12');
export const SunIcon = () => icon('M12 4V2m0 20v-2m8-8h2M2 12h2m13.66-5.66 1.41-1.41M4.93 19.07l1.41-1.41m0-11.32L4.93 4.93m14.14 14.14-1.41-1.41M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z');
export const MoonIcon = () => icon('M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z');
export const SparkIcon = () => icon('M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4z');
export const ExtIcon = () => icon('M14 4h6v6M20 4l-9 9M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5');
