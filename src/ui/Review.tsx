import { useMemo, useRef, useState } from 'react';
import { estimateJudgeCost, judgePairs } from '../engine/index.ts';
import type { Article, Pair } from '../engine/types.ts';
import { fmt, t } from '../i18n.ts';
import { SparkIcon } from './bits.tsx';

type Provider = 'anthropic' | 'openai';
const MODELS: Record<Provider, string[]> = {
  anthropic: ['claude-haiku-5-5', 'claude-sonnet-5-5'],
  openai: ['gpt-5-mini', 'gpt-5'],
};
const keyName = (p: Provider) => `helplint.key.${p}`;
const load = (k: string) => {
  try {
    return localStorage.getItem(k) ?? '';
  } catch {
    return '';
  }
};

/** Optional LLM review with the user's own key: tells duplicates from similar topics and finds contradictions. */
export function Review({ pairs, articles, onDone }: { pairs: Pair[]; articles: Article[]; onDone(judged: Pair[]): void }) {
  const [provider, setProvider] = useState<Provider>(() => (load('helplint.provider') as Provider) || 'anthropic');
  const [key, setKey] = useState(() => load(keyName(provider)));
  const [remember, setRemember] = useState(() => !!load(keyName(provider)));
  const [model, setModel] = useState(MODELS[provider][0]);
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  const todo = useMemo(() => pairs.filter((p) => !p.verdict || p.verdict.model === 'heuristic'), [pairs]);
  const target = todo.length ? todo : pairs;
  const cost = useMemo(() => estimateJudgeCost(target, articles, model), [target, articles, model]);

  const switchProvider = (p: Provider) => {
    setProvider(p);
    setModel(MODELS[p][0]);
    setKey(load(keyName(p)));
    setRemember(!!load(keyName(p)));
  };

  const run = async () => {
    setError(null);
    try {
      localStorage.setItem('helplint.provider', provider);
      if (remember) localStorage.setItem(keyName(provider), key);
      else localStorage.removeItem(keyName(provider));
    } catch {
      /* storage blocked */
    }
    abort.current = new AbortController();
    setBusy({ done: 0, total: target.length });
    try {
      const judged = await judgePairs(target, articles, {
        provider,
        apiKey: key.trim(),
        model,
        concurrency: 4,
        signal: abort.current.signal,
        onProgress: (done, total) => setBusy({ done, total }),
      });
      onDone(judged);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="group">
      <h4>{t('AI review', 'Проверка ИИ', 'AI 审核')}</h4>
      <p className="hint" style={{ marginTop: 0 }}>
        {t(
          'Similarity finds candidates. An LLM tells real duplicates from similar topics and quotes contradictions.',
          'Сходство находит кандидатов. LLM отличает настоящие дубликаты от похожих тем и цитирует противоречия.',
          '相似度负责找候选；大模型区分真正的重复与相近主题，并引用矛盾之处。',
        )}
      </p>
      <div className="seg" style={{ margin: '8px 0' }}>
        <button className={provider === 'anthropic' ? 'on' : ''} onClick={() => switchProvider('anthropic')}>
          Claude
        </button>
        <button className={provider === 'openai' ? 'on' : ''} onClick={() => switchProvider('openai')}>
          OpenAI
        </button>
      </div>
      <div className="field">
        <label>{t('API key', 'API-ключ', 'API 密钥')}</label>
        <input className="input" type="password" value={key} placeholder={provider === 'anthropic' ? 'sk-ant-…' : 'sk-…'} onChange={(e) => setKey(e.target.value)} autoComplete="off" />
      </div>
      <div className="field">
        <label>{t('Model', 'Модель', '模型')}</label>
        <select className="input" value={model} onChange={(e) => setModel(e.target.value)}>
          {MODELS[provider].map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      </div>
      <label className="check">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        {t('Remember the key on this device', 'Запомнить ключ на этом устройстве', '在此设备上记住密钥')}
      </label>
      {busy ? (
        <>
          <div className="small">
            {t('Reviewing', 'Проверяю', '审核中')} {busy.done}/{busy.total}…{' '}
            <button className="btn small ghost" onClick={() => abort.current?.abort()}>
              {t('Stop', 'Стоп', '停止')}
            </button>
          </div>
          <div className="progress">
            <i style={{ width: `${(100 * busy.done) / Math.max(1, busy.total)}%` }} />
          </div>
        </>
      ) : (
        <button className="btn primary" style={{ width: '100%', justifyContent: 'center' }} disabled={!key.trim() || !target.length} onClick={run}>
          <SparkIcon />
          {t(`Review ${target.length} pairs`, `Проверить ${target.length} пар`, `审核 ${target.length} 对`)} · ≈ ${fmt(cost.usd, cost.usd < 0.1 ? 3 : 2)}
        </button>
      )}
      {error && <p className="hint" style={{ color: 'var(--conflict)' }}>{error}</p>}
      <p className="hint">
        {t(
          'The key goes only from your browser to the provider. Article texts are sent to the model for review.',
          'Ключ уходит только из браузера к провайдеру. Тексты статей отправляются модели на проверку.',
          '密钥只会从浏览器直接发送给服务商。文章内容会发送给模型审核。',
        )}
      </p>
    </div>
  );
}
