import { useState } from 'react';
import type { DraftMatch } from '../engine/index.ts';
import type { Article } from '../engine/types.ts';
import { fmt, t } from '../i18n.ts';

/** "Check before you publish": paste a draft, see the existing articles it repeats. */
export function DraftCheck({
  articles,
  maybe,
  examples,
  onCheck,
}: {
  articles: Map<string, Article>;
  /** similarity above which the closest article deserves a look even without a confident match */
  maybe: number;
  examples: { title: string; body: string }[];
  onCheck(draft: { title: string; body: string }, status: (s: string) => void): Promise<DraftMatch[]>;
}) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [matches, setMatches] = useState<DraftMatch[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const check = async () => {
    setError(null);
    setMatches(null);
    try {
      setMatches(await onCheck({ title, body }, setStatus));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStatus(null);
    }
  };
  const top = matches?.[0];
  const dup = !!top?.match;
  const close = !dup && !!top && top.similarity >= maybe;

  return (
    <div className="draft">
      <div>
        <div className="field" style={{ marginTop: 0 }}>
          <label>{t('Draft title', 'Заголовок черновика', '草稿标题')}</label>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('How do I get a refund?', 'Как вернуть деньги?', '如何申请退款？')} />
        </div>
        <div className="field">
          <label>{t('Draft text', 'Текст черновика', '草稿正文')}</label>
          <textarea className="input" rows={9} value={body} onChange={(e) => setBody(e.target.value)} />
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn primary" disabled={!(title + body).trim() || !!status} onClick={check}>
            {t('Check before publishing', 'Проверить перед публикацией', '发布前检查')}
          </button>
          {examples.slice(0, 3).map((ex, i) => (
            <button key={i} className="btn small" onClick={() => (setTitle(ex.title), setBody(ex.body), setMatches(null))}>
              {t('Example', 'Пример', '示例')} {i + 1}
            </button>
          ))}
        </div>
        {status && <p className="hint">{status}</p>}
        {error && <p className="hint" style={{ color: 'var(--conflict)' }}>{error}</p>}
      </div>
      <div>
        {matches && (
          <>
            <div className={`banner ${dup ? 'err' : ''}`}>
              {close
                ? t(`Possibly covered by “${articles.get(top!.id)?.title}”. Check the closest articles before publishing.`, `Возможно, это уже есть: «${articles.get(top!.id)?.title}». Посмотрите ближайшие статьи перед публикацией.`, `可能已有类似内容：“${articles.get(top!.id)?.title}”。发布前请查看最相近的文章。`)
                : dup
                ? t(`Already covered: “${articles.get(top!.id)?.title}”. Update that article instead of publishing a new one.`, `Уже есть: «${articles.get(top!.id)?.title}». Лучше обновить эту статью, чем публиковать новую.`, `已有相同内容：“${articles.get(top!.id)?.title}”。建议更新该文章，而不是发布新文章。`)
                : t('Looks new — nothing in the knowledge base says the same thing.', 'Похоже, это новая тема: в базе знаний ничего такого нет.', '看起来是新内容：知识库中没有相同的文章。')}
            </div>
            {matches.map((m) => {
              const a = articles.get(m.id);
              return (
                <div key={m.id} className="match">
                  <div>
                    <b style={{ fontSize: 13.5 }}>{a?.title}</b>
                    <div className="small muted">{[a?.category, a?.id].filter(Boolean).join(' · ')}</div>
                  </div>
                  <div>
                    <div className="small num" style={{ textAlign: 'right' }}>
                      {fmt(m.similarity * 100, 0)}%
                    </div>
                    <div className="bar">
                      <i style={{ width: `${Math.max(0, m.similarity) * 100}%`, background: m.match ? 'var(--dup)' : undefined }} />
                    </div>
                  </div>
                </div>
              );
            })}
          </>
        )}
        {!matches && (
          <p className="muted small" style={{ marginTop: 0 }}>
            {t(
              'Writers often re-create articles that already exist under another title. Paste a draft to see the closest existing articles before it goes live.',
              'Авторы часто заново пишут статьи, которые уже есть под другим названием. Вставьте черновик — увидите самые похожие статьи до публикации.',
              '作者经常以不同标题重写已有文章。粘贴草稿，即可在发布前看到最相近的现有文章。',
            )}
          </p>
        )}
      </div>
    </div>
  );
}
