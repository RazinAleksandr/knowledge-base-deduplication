import { useMemo, useState } from 'react';
import type { Article } from '../engine/types.ts';
import { t } from '../i18n.ts';
import type { Issue } from '../issues.ts';

const PALETTE = ['#6e56cf', '#2b8cff', '#12a594', '#e5a50a', '#d6409f', '#8e4ec6', '#0091ff', '#30a46c', '#f76b15', '#7c8594'];

/** The knowledge base as a map: similar articles sit close together; duplicate and conflict pairs are linked. */
export function MapView({ articles, coords, issues, onOpen, height = 520 }: { articles: Article[]; coords: { x: number; y: number }[]; issues: Issue[]; onOpen(i: Issue): void; height?: number }) {
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const W = 1000;
  const H = (W * height) / 1000;
  const pad = 30;
  const idx = useMemo(() => new Map(articles.map((a, i) => [a.id, i])), [articles]);
  const cats = useMemo(() => [...new Set(articles.map((a) => a.category || '—'))], [articles]);
  const color = (a: Article) => PALETTE[cats.indexOf(a.category || '—') % PALETTE.length];
  const P = (i: number) => ({ x: pad + coords[i].x * (W - 2 * pad), y: pad + coords[i].y * (H - 2 * pad) });
  const flagged = useMemo(() => {
    const m = new Map<string, Issue>();
    for (const i of issues) if (i.kind !== 'related') for (const id of i.ids) if (!m.has(id) || i.kind === 'conflict') m.set(id, i);
    return m;
  }, [issues]);
  const links = issues.filter((i) => i.kind !== 'related').flatMap((i) => i.pairs.map((p) => ({ i, p })));

  if (coords.length !== articles.length) return <div className="empty">{t('Building the map…', 'Строю карту…', '正在生成地图…')}</div>;
  return (
    <>
      <div className="map-wrap" onMouseLeave={() => setTip(null)}>
        <svg className="map-svg" viewBox={`0 0 ${W} ${H}`} style={{ height }}>
          {links.map(({ i, p }) => {
            const a = idx.get(p.a);
            const b = idx.get(p.b);
            if (a === undefined || b === undefined) return null;
            const A = P(a);
            const B = P(b);
            return (
              <line
                key={`${p.a}|${p.b}`}
                x1={A.x}
                y1={A.y}
                x2={B.x}
                y2={B.y}
                stroke={i.kind === 'conflict' ? 'var(--conflict)' : 'var(--dup)'}
                strokeWidth={2.2}
                strokeOpacity={0.85}
                style={{ cursor: 'pointer' }}
                onClick={() => onOpen(i)}
              />
            );
          })}
          {articles.map((a, k) => {
            const { x, y } = P(k);
            const issue = flagged.get(a.id);
            return (
              <circle
                key={a.id}
                cx={x}
                cy={y}
                r={issue ? 7 : 5}
                fill={color(a)}
                fillOpacity={issue ? 1 : 0.55}
                stroke={issue ? (issue.kind === 'conflict' ? 'var(--conflict)' : 'var(--dup)') : 'var(--panel)'}
                strokeWidth={issue ? 2.5 : 1}
                style={{ cursor: issue ? 'pointer' : 'default' }}
                onMouseEnter={() => setTip({ x, y, text: a.title })}
                onClick={() => issue && onOpen(issue)}
              />
            );
          })}
        </svg>
        {tip && (
          <div className="map-tip" style={{ left: `${(tip.x / W) * 100}%`, top: tip.y * (height / H) + 12 }}>
            {tip.text}
          </div>
        )}
      </div>
      <div className="legend">
        {cats.map((c) => (
          <span key={c}>
            <i style={{ background: PALETTE[cats.indexOf(c) % PALETTE.length] }} />
            {c}
          </span>
        ))}
        <span>
          <i className="line" style={{ background: 'var(--dup)' }} />
          {t('duplicates', 'дубликаты', '重复')}
        </span>
        <span>
          <i className="line" style={{ background: 'var(--conflict)' }} />
          {t('conflicts', 'противоречия', '矛盾')}
        </span>
      </div>
    </>
  );
}
