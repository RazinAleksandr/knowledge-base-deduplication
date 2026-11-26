import { useMemo, useState } from 'react';
import type { Article } from '../engine/types.ts';
import { fmt, t } from '../i18n.ts';
import type { Issue } from '../issues.ts';
import { Chip } from './bits.tsx';

const date = (iso?: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short' }) : '');

export function IssueList({ issues, articles, selected, onOpen }: { issues: Issue[]; articles: Map<string, Article>; selected: string | null; onOpen(i: Issue): void }) {
  const [showRelated, setShowRelated] = useState(false);
  const main = issues.filter((i) => i.kind !== 'related');
  const related = issues.filter((i) => i.kind === 'related');
  const list = useMemo(() => (showRelated ? [...main, ...related] : main), [main, related, showRelated]);
  if (!issues.length) return <div className="empty">{t('No duplicates or conflicts above this threshold.', 'Выше этого порога дубликатов и противоречий нет.', '在此阈值之上没有重复或矛盾。')}</div>;
  return (
    <div className="issues">
      {list.map((i) => (
        <IssueCard key={i.key} issue={i} articles={articles} selected={selected === i.key} onOpen={() => onOpen(i)} />
      ))}
      {related.length > 0 && (
        <button className="btn ghost" style={{ alignSelf: 'center' }} onClick={() => setShowRelated(!showRelated)}>
          {showRelated
            ? t('Hide similar topics', 'Скрыть похожие темы', '隐藏主题相近的文章')
            : t(`Show ${related.length} pairs on similar topics (not duplicates)`, `Показать похожие темы: ${related.length} пар (не дубликаты)`, `显示 ${related.length} 对主题相近的文章（非重复）`)}
        </button>
      )}
    </div>
  );
}

function IssueCard({ issue: i, articles, selected, onOpen }: { issue: Issue; articles: Map<string, Article>; selected: boolean; onOpen(): void }) {
  const v = i.pairs[0].verdict;
  const reason = i.kind === 'duplicate' ? i.pairs.find((p) => p.verdict?.model !== 'heuristic')?.verdict?.reason ?? v?.reason : v?.reason;
  const quotes = i.kind === 'conflict' ? v?.conflicts ?? [] : [];
  const by = v && v.model !== 'heuristic' ? v.model : null;
  return (
    <div className={`issue ${selected ? 'sel' : ''}`} onClick={onOpen}>
      <div className="issue-top">
        <Chip kind={i.kind} n={i.ids.length} />
        <span className="sim">
          {t('similarity', 'сходство', '相似度')} {fmt(i.similarity * 100, 0)}%
        </span>
        <span className="spacer" />
        {by && <span className="sim">{t('checked by', 'проверено', '审核模型')} {by}</span>}
      </div>
      <div className={`issue-arts ${i.ids.length > 2 ? 'many' : ''}`}>
        {i.ids.map((id) => {
          const a = articles.get(id);
          if (!a) return null;
          const keep = i.kind === 'duplicate' && i.keep === id;
          return (
            <div key={id} className={`art ${keep ? 'keep' : ''}`}>
              <b title={a.title}>
                {a.title}
                {keep && <span className="tag">{t('keep', 'оставить', '保留')}</span>}
              </b>
              <div className="meta">{[a.category, a.folder, date(a.updatedAt), a.id].filter(Boolean).join(' · ')}</div>
            </div>
          );
        })}
      </div>
      {quotes.length > 0 && (
        <div className="quotes">
          <blockquote>“{quotes[0].a}”</blockquote>
          <blockquote>“{quotes[0].b}”</blockquote>
        </div>
      )}
      {reason && <p className="reason">{reason}</p>}
    </div>
  );
}
