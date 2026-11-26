import { useEffect, useMemo } from 'react';
import type { Article } from '../engine/types.ts';
import { fmt, t } from '../i18n.ts';
import { sharedSentences, type Issue } from '../issues.ts';
import { Chip, ExtIcon } from './bits.tsx';

/** Side-by-side view of the first two articles of an issue: shared sentences highlighted, conflicting quotes outlined. */
export function Compare({ issue, articles, onClose }: { issue: Issue; articles: Map<string, Article>; onClose(): void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const [a, b] = issue.ids.map((id) => articles.get(id)!);
  const pair = issue.pairs.find((p) => (p.a === a.id && p.b === b.id) || (p.a === b.id && p.b === a.id)) ?? issue.pairs[0];
  const quotes = pair.verdict?.conflicts ?? [];
  const ta = useMemo(() => displayText(a.body), [a]);
  const tb = useMemo(() => displayText(b.body), [b]);
  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <Chip kind={issue.kind} n={issue.ids.length} />
          <span className="sim">
            {t('similarity', 'сходство', '相似度')} {fmt(pair.similarity * 100, 0)}% · {t('word overlap', 'общие слова', '词语重合')} {fmt(pair.lexical * 100, 0)}%
            {pair.levels.title !== undefined && ` · ${t('titles', 'заголовки', '标题')} ${fmt(pair.levels.title * 100, 0)}%`}
          </span>
          <span className="spacer" />
          <span className="small muted">{t('Highlighted: sentences both articles share', 'Подсвечено: предложения, которые есть в обеих статьях', '高亮：两篇文章共有的句子')}</span>
          <button className="btn ghost" onClick={onClose}>
            ✕
          </button>
        </div>
        {pair.verdict?.reason && (
          <div className="banner" style={{ margin: '12px 18px 0' }}>
            {pair.verdict.reason}
          </div>
        )}
        <div className="modal-body">
          {[
            [a, ta, tb, quotes.map((q) => q.a)],
            [b, tb, ta, quotes.map((q) => q.b)],
          ].map(([art, text, other, qs]) => (
            <Doc key={(art as Article).id} article={art as Article} text={text as string} other={other as string} quotes={qs as string[]} keep={issue.kind === 'duplicate' && issue.keep === (art as Article).id} />
          ))}
        </div>
      </div>
    </div>
  );
}

function Doc({ article, text, other, quotes, keep }: { article: Article; text: string; other: string; quotes: string[]; keep: boolean }) {
  // Paragraph by paragraph, so the article keeps its shape; sentences shared with the other article are marked.
  const paras = useMemo(() => text.split(/\n+/).filter((x) => x.trim()).map((p) => sharedSentences(p, other)), [text, other]);
  const hit = (s: string) => quotes.some((q) => q && (s.includes(q.slice(0, 40)) || q.includes(s.slice(0, 40))));
  return (
    <div>
      <div className="small muted">
        {[article.category, article.folder, article.updatedAt?.slice(0, 10), article.id].filter(Boolean).join(' · ')}
        {keep && <b style={{ color: 'var(--ok)', marginLeft: 8 }}>{t('Suggested to keep', 'Предлагается оставить', '建议保留')}</b>}
      </div>
      <h2>{article.title}</h2>
      {article.url && /^https?:/.test(article.url) && (
        <a href={article.url} target="_blank" rel="noreferrer" className="small">
          <ExtIcon /> {t('Open article', 'Открыть статью', '打开文章')}
        </a>
      )}
      <div className="doc">
        {paras.map((parts, k) => (
          <p key={k} style={{ margin: '0 0 10px' }}>
            {parts.map((p, i) => (
              <span key={i}>
                {hit(p.text) ? <mark className="x">{p.text}</mark> : p.shared ? <mark>{p.text}</mark> : p.text}{' '}
              </span>
            ))}
          </p>
        ))}
      </div>
    </div>
  );
}

/** HTML / Markdown → readable text that keeps paragraphs and list items (the engine's cleanText flattens them). */
function displayText(raw: string): string {
  let s = raw
    .replace(/<\s*(br|\/p|\/li|\/h\d|\/div|\/tr|\/blockquote)\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  s = s
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/(^|\s)[*_](\S[^*_]*?)[*_](?=\s|$|[.,;:!?])/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*[-*+]\s+/gm, '• ')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  return s.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}
