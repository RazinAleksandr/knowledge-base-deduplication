import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildIndex,
  checkDraft,
  createEmbedder,
  DEFAULT_MODEL,
  findPairs,
  getTuning,
  healthScore,
  heuristicVerdict,
  loadDemoBundle,
  projectMap,
  type DraftMatch,
  type Embedder,
  type Index,
} from './engine/index.ts';
import type { DemoDataset, KnowledgeBase, Pair, Verdict } from './engine/types.ts';
import demo from '../data/demo/helpcenter.json';
import { fmt, LANGS, setLang, t, useLang } from './i18n.ts';
import { buildIssues, removable, type Issue } from './issues.ts';
import { importFiles } from './io/import.ts';
import { fetchZendesk } from './io/zendesk.ts';
import { download, issuesToCsv, issuesToMarkdown } from './io/export.ts';
import { Logo, MoonIcon, Ring, SunIcon, UploadIcon } from './ui/bits.tsx';
import { IssueList } from './ui/IssueList.tsx';
import { Compare } from './ui/Compare.tsx';
import { MapView } from './ui/MapView.tsx';
import { DraftCheck } from './ui/DraftCheck.tsx';
import { Review } from './ui/Review.tsx';
import { HowItWorks } from './ui/HowItWorks.tsx';

type Theme = 'light' | 'dark';
type Tab = 'issues' | 'map' | 'draft';
interface Stage {
  label: string;
  done: number;
  total: number;
}

const DEMO = demo as unknown as DemoDataset;
const pairKey = (p: { a: string; b: string }) => (p.a < p.b ? `${p.a}|${p.b}` : `${p.b}|${p.a}`);

function initialTheme(): Theme {
  try {
    const v = localStorage.getItem('helplint.theme');
    if (v === 'light' || v === 'dark') return v;
  } catch {
    /* storage blocked */
  }
  return 'light';
}

export function App() {
  const lang = useLang();
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [kb, setKb] = useState<KnowledgeBase | null>(null);
  const [index, setIndex] = useState<Index | null>(null);
  const [model, setModel] = useState(DEFAULT_MODEL);
  const [demoDrafts, setDemoDrafts] = useState<{ id: string; matches: DraftMatch[] }[]>([]);
  const [verdicts, setVerdicts] = useState<Map<string, Verdict>>(new Map());
  const [coords, setCoords] = useState<{ x: number; y: number }[]>([]);
  // null = the per-level thresholds calibrated for the model; a number = one threshold for every level
  const [threshold, setThreshold] = useState<number | null>(null);
  const [stage, setStage] = useState<Stage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('issues');
  const [open, setOpen] = useState<Issue | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [how, setHow] = useState(false);
  const [url, setUrl] = useState('');
  const [dragging, setDragging] = useState(false);
  const [menu, setMenu] = useState(false);
  const embedder = useRef<Promise<Embedder> | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('helplint.theme', theme);
    } catch {
      /* storage blocked */
    }
  }, [theme]);

  // ── demo: precomputed index, verdicts and map, so the first screen is instant
  const loadDemo = useCallback(async () => {
    setError(null);
    setStage({ label: t('Opening the demo help center…', 'Открываю демо-справку…', '正在打开演示帮助中心…'), done: 0, total: 1 });
    try {
      const articles = DEMO.articles;
      const bundle = await loadDemoBundle(import.meta.env.BASE_URL, articles);
      setKb({ name: DEMO.company, articles, source: 'demo', note: t('fictional company · demo data', 'вымышленная компания · демо-данные', '虚构公司 · 演示数据') });
      setModel(bundle.meta.model);
      embedder.current = null;
      setIndex(bundle.index);
      setVerdicts(new Map(bundle.pairs.filter((p) => p.verdict).map((p) => [pairKey(p), p.verdict!])));
      setCoords(bundle.map);
      setDemoDrafts(bundle.drafts);
      setThreshold(bundle.meta.threshold ?? null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStage(null);
    }
  }, []);
  useEffect(() => {
    loadDemo();
  }, [loadDemo]);

  const getEmbedder = useCallback(
    (onStatus?: (s: string) => void) => {
      if (!embedder.current) {
        const pending = createEmbedder({
          model,
          onStatus: (s) =>
            onStatus?.(
              s.phase === 'download'
                ? `${t('Downloading the model', 'Загружаю модель', '正在下载模型')} ${s.progress !== undefined ? `${Math.round(s.progress)}%` : '…'}`
                : s.phase === 'load'
                  ? t('Loading the model…', 'Запускаю модель…', '正在加载模型…')
                  : t('Model ready', 'Модель готова', '模型已就绪'),
            ),
        });
        pending.catch(() => (embedder.current = null));
        embedder.current = pending;
      }
      return embedder.current;
    },
    [model],
  );

  // ── any other knowledge base: embed it here, in the browser
  const analyze = useCallback(
    async (next: KnowledgeBase) => {
      setKb(next);
      setIndex(null);
      setThreshold(null);
      setDemoDrafts([]);
      setVerdicts(new Map());
      setCoords([]);
      setOpen(null);
      setSelected(null);
      setTab('issues');
      setError(null);
      try {
        const emb = await getEmbedder((s) => setStage({ label: s, done: 0, total: 1 }));
        const idx = await buildIndex(next, emb, {}, (p) =>
          setStage({ label: `${t('Reading articles on your device', 'Читаю статьи на вашем устройстве', '正在本机读取文章')} · ${p.stage}`, done: p.done, total: p.total }),
        );
        setIndex(idx);
        setStage({ label: t('Drawing the map…', 'Рисую карту…', '正在绘制地图…'), done: 1, total: 1 });
        await new Promise((r) => setTimeout(r, 30));
        setCoords(projectMap(idx));
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setStage(null);
      }
    },
    [getEmbedder],
  );

  const scanUrl = async () => {
    if (!url.trim()) return;
    setError(null);
    setStage({ label: t('Reading the help center…', 'Читаю справочный центр…', '正在读取帮助中心…'), done: 0, total: 1 });
    try {
      const next = await fetchZendesk(url, { onProgress: (done, total) => setStage({ label: t('Reading the help center…', 'Читаю справочный центр…', '正在读取帮助中心…'), done, total }) });
      await analyze(next);
    } catch (e) {
      setError((e as Error).message);
      setStage(null);
    }
  };

  const openFiles = useCallback(
    async (files: File[]) => {
      setError(null);
      try {
        await analyze(await importFiles(files));
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [analyze],
  );

  useEffect(() => {
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) {
        e.preventDefault();
        setDragging(true);
      }
    };
    const leave = (e: DragEvent) => !e.relatedTarget && setDragging(false);
    const drop = (e: DragEvent) => {
      e.preventDefault();
      setDragging(false);
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length) openFiles(files);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [openFiles]);

  useEffect(() => {
    const close = () => setMenu(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, []);

  // ── results
  const articles = useMemo(() => new Map((kb?.articles ?? []).map((a) => [a.id, a])), [kb]);
  const pairs = useMemo<Pair[]>(
    () =>
      index
        ? findPairs(index, threshold === null ? {} : { threshold }).map((p) => ({
            ...p,
            verdict: verdicts.get(pairKey(p)) ?? heuristicVerdict(p, { model: index.model, articles: kb?.articles }),
          }))
        : [],
    [index, threshold, verdicts, kb],
  );
  const issues = useMemo(() => buildIssues(pairs, kb?.articles ?? []), [pairs, kb]);
  const health = useMemo(() => healthScore(kb?.articles.length ?? 0, pairs), [kb, pairs]);
  const counts = {
    conflict: issues.filter((i) => i.kind === 'conflict').length,
    duplicate: issues.filter((i) => i.kind === 'duplicate').length,
    related: issues.filter((i) => i.kind === 'related').length,
  };
  const calibrated = Math.min(...Object.values(getTuning(model).thresholds));
  const sliderMin = Math.max(0.5, Math.floor((calibrated - 0.15) * 100) / 100);
  const reviewed = pairs.some((p) => p.verdict && p.verdict.model !== 'heuristic');
  const judgedBy = pairs.find((p) => p.verdict && p.verdict.model !== 'heuristic')?.verdict?.model;

  const onReviewed = (judged: Pair[]) =>
    setVerdicts((old) => {
      const m = new Map(old);
      for (const p of judged) if (p.verdict) m.set(pairKey(p), p.verdict);
      return m;
    });

  const onCheck = async (draft: { title: string; body: string }, status: (s: string) => void): Promise<DraftMatch[]> => {
    if (!index) throw new Error(t('The knowledge base is still loading.', 'База знаний ещё загружается.', '知识库仍在加载。'));
    // Demo drafts were checked ahead of time, so the examples answer instantly without downloading the model.
    const k = DEMO.drafts.findIndex((d) => d.title === draft.title && d.body === draft.body);
    const pre = kb?.source === 'demo' && k >= 0 ? demoDrafts.find((r) => r.id === DEMO.drafts[k].id) : undefined;
    if (pre) return pre.matches.slice(0, 5);
    const emb = await getEmbedder(status);
    status(t('Comparing…', 'Сравниваю…', '正在比较…'));
    return (await checkDraft(index, emb, draft, { topK: 5 })).slice(0, 5);
  };

  const openIssue = (i: Issue) => {
    setSelected(i.key);
    setOpen(i);
  };

  const exportCsv = () => kb && download(`${slug(kb.name)}-issues.csv`, issuesToCsv(issues, articles), 'text/csv');
  const exportMd = () => kb && download(`${slug(kb.name)}-report.md`, issuesToMarkdown(kb, issues, articles, health.score), 'text/markdown');

  return (
    <>
      <div className="app" data-lang={lang}>
        <header className="topbar">
          <div className="brand">
            <Logo />
            <div>
              <b>Helplint</b>
              <small>{t('Duplicates and contradictions in your help center', 'Дубликаты и противоречия в базе знаний', '帮助中心里的重复与矛盾')}</small>
            </div>
          </div>
          <form
            className="url-box"
            onSubmit={(e) => {
              e.preventDefault();
              scanUrl();
            }}
          >
            <span>{t('Zendesk help center', 'Справка на Zendesk', 'Zendesk 帮助中心')}</span>
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="help.yourcompany.com" spellCheck={false} />
            <button type="submit" disabled={!!stage}>
              {t('Scan', 'Проверить', '扫描')}
            </button>
          </form>
          <button className="btn" onClick={() => fileRef.current?.click()}>
            <UploadIcon /> {t('Upload export', 'Загрузить экспорт', '上传导出文件')}
          </button>
          <input
            ref={fileRef}
            type="file"
            hidden
            multiple
            accept=".json,.csv,.tsv,.txt,.md,.mdx,.markdown"
            onChange={(e) => {
              const f = [...(e.target.files ?? [])];
              if (f.length) openFiles(f);
              e.target.value = '';
            }}
          />
          {kb?.source !== 'demo' && (
            <button className="btn ghost" onClick={loadDemo}>
              {t('Demo', 'Демо', '演示')}
            </button>
          )}
          <div className="spacer" />
          <div className="seg">
            {LANGS.map((l) => (
              <button key={l.id} className={lang === l.id ? 'on' : ''} onClick={() => setLang(l.id)}>
                {l.title}
              </button>
            ))}
          </div>
          <button className="btn ghost" title={t('Theme', 'Тема', '主题')} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
            {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
          </button>
          <button className="btn ghost" onClick={() => setHow(true)}>
            {t('How it works', 'Как это работает', '工作原理')}
          </button>
          <div className="menu-wrap" onClick={(e) => e.stopPropagation()}>
            <button className="btn dark" disabled={!issues.length} onClick={() => setMenu(!menu)}>
              {t('Export', 'Экспорт', '导出')} ▾
            </button>
            {menu && (
              <div className="menu">
                <button onClick={() => (exportMd(), setMenu(false))}>
                  {t('Report (Markdown)', 'Отчёт (Markdown)', '报告（Markdown）')}
                  <small>{t('For a ticket or a doc: what to merge and fix', 'Для задачи или документа: что объединить и исправить', '用于工单或文档：需要合并与修正的内容')}</small>
                </button>
                <button onClick={() => (exportCsv(), setMenu(false))}>
                  {t('Issues (CSV)', 'Список проблем (CSV)', '问题列表（CSV）')}
                  <small>{t('Every pair with its verdict', 'Все пары с вердиктом', '每一对及其判定')}</small>
                </button>
              </div>
            )}
          </div>
        </header>

        <div className="layout">
          <aside className="sidebar">
            <div className="group">
              <h4>{t('Knowledge base', 'База знаний', '知识库')}</h4>
              <div style={{ fontWeight: 650, fontSize: 15 }}>{kb?.name ?? '…'}</div>
              {kb?.note && <div className="small muted">{kb.note}</div>}
              <div className="kv" style={{ marginTop: 8 }}>
                <span>{t('Articles', 'Статей', '文章')}</span>
                <b className="num">{fmt(kb?.articles.length ?? 0, 0)}</b>
              </div>
              <div className="kv">
                <span>{t('Candidate pairs', 'Пар-кандидатов', '候选对')}</span>
                <b className="num">{fmt(pairs.length, 0)}</b>
              </div>
              <div className="kv">
                <span>{t('Embedding model', 'Модель эмбеддингов', '向量模型')}</span>
                <span className="small">{model.split('/').pop()}</span>
              </div>
              <div className="kv">
                <span>{t('Verdicts', 'Вердикты', '判定')}</span>
                <span className="small">{reviewed ? judgedBy : t('similarity only', 'только сходство', '仅相似度')}</span>
              </div>
            </div>
            <div className="group">
              <h4>{t('Sensitivity', 'Чувствительность', '灵敏度')}</h4>
              <div className="field" style={{ marginTop: 0 }}>
                <label>
                  <span>{t('Similarity threshold', 'Порог сходства', '相似度阈值')}</span>
                  <b className="num">{threshold === null ? t('calibrated', 'откалиброван', '已校准') : `${fmt(threshold * 100, 0)}%`}</b>
                </label>
                <input type="range" min={sliderMin} max={0.99} step={0.005} value={threshold ?? calibrated} onChange={(e) => setThreshold(Number(e.target.value))} />
              </div>
              <p className="hint">
                {t('Lower finds more rewrites, but more pairs that only share a topic.', 'Ниже — больше переписанных дублей, но и больше пар, у которых общая только тема.', '阈值越低，找到的改写越多，但只是主题相近的对也越多。')}
              </p>
            </div>
            {kb && index && <Review pairs={pairs} articles={kb.articles} onDone={onReviewed} />}
          </aside>

          <main className="content">
            {error && <div className="banner err">{error}</div>}
            {stage && (
              <div className="card" style={{ padding: '12px 14px' }}>
                <div className="small">
                  {stage.label} {stage.total > 1 && `${fmt(stage.done, 0)} / ${fmt(stage.total, 0)}`}
                </div>
                <div className="progress">
                  <i style={{ width: `${stage.total > 1 ? (100 * stage.done) / stage.total : 30}%` }} />
                </div>
              </div>
            )}

            <div className="kpis">
              <div className="card kpi health">
                <Ring score={health.score} />
                <div>
                  <div className="label">{t('Knowledge-base health', 'Здоровье базы знаний', '知识库健康度')}</div>
                  <div className="foot">
                    {health.score >= 85
                      ? t('In good shape', 'В хорошем состоянии', '状态良好')
                      : health.score >= 65
                        ? t('Needs a cleanup', 'Нужна чистка', '需要清理')
                        : t('Your bot will give wrong answers', 'Бот будет ошибаться', '机器人会答错')}
                  </div>
                </div>
              </div>
              <div className="card kpi conflict">
                <div className="label">{t('Contradictions', 'Противоречия', '矛盾')}</div>
                <div className="value">{counts.conflict}</div>
                <div className="foot">{reviewed ? t('pairs that disagree on facts', 'пар расходятся в фактах', '对在事实上不一致') : t('run AI review to find them', 'запустите проверку ИИ', '运行 AI 审核以查找')}</div>
              </div>
              <div className="card kpi dup">
                <div className="label">{t('Duplicate groups', 'Группы дубликатов', '重复组')}</div>
                <div className="value">{counts.duplicate}</div>
                <div className="foot">
                  {t(`${removable(issues)} articles can be merged away`, `${removable(issues)} статей можно объединить`, `可合并掉 ${removable(issues)} 篇文章`)}
                </div>
              </div>
              <div className="card kpi">
                <div className="label">{t('Similar topics', 'Похожие темы', '主题相近')}</div>
                <div className="value">{counts.related}</div>
                <div className="foot">{t('related, not duplicates', 'связаны, но не дубли', '相关但不重复')}</div>
              </div>
            </div>

            <section className="card">
              <div className="tabs">
                <button className={tab === 'issues' ? 'on' : ''} onClick={() => setTab('issues')}>
                  {t('Issues', 'Проблемы', '问题')} <span className="count">{counts.conflict + counts.duplicate}</span>
                </button>
                <button className={tab === 'map' ? 'on' : ''} onClick={() => setTab('map')}>
                  {t('Map', 'Карта', '地图')}
                </button>
                <button className={tab === 'draft' ? 'on' : ''} onClick={() => setTab('draft')}>
                  {t('Check a draft', 'Проверить черновик', '检查草稿')}
                </button>
              </div>
              {tab === 'issues' && <IssueList issues={issues} articles={articles} selected={selected} onOpen={openIssue} />}
              {tab === 'map' && kb && <MapView articles={kb.articles} coords={coords} issues={issues} onOpen={openIssue} />}
              {tab === 'draft' && <DraftCheck articles={articles} maybe={getTuning(model).draftMatch - 0.05} examples={kb?.source === 'demo' ? DEMO.drafts : []} onCheck={onCheck} />}
            </section>

            <p className="small muted" style={{ margin: '2px 4px 10px' }}>
              {kb?.source === 'demo'
                ? t(
                    `Demo: a fictional company's help center with known duplicates and contradictions. Verdicts were precomputed with ${judgedBy ?? 'Claude'}; scan your own help center above.`,
                    `Демо: справочный центр вымышленной компании с известными дубликатами и противоречиями. Вердикты заранее посчитаны моделью ${judgedBy ?? 'Claude'}; проверьте свою справку вверху.`,
                    `演示：一家虚构公司的帮助中心，含已知的重复与矛盾。判定由 ${judgedBy ?? 'Claude'} 预先计算；可在上方扫描你自己的帮助中心。`,
                  )
                : t('Everything runs in your browser — articles never leave your device unless you start an AI review.', 'Всё считается в браузере — статьи не покидают устройство, пока вы не запустите проверку ИИ.', '一切都在浏览器中运行——除非你启动 AI 审核，文章不会离开你的设备。')}
            </p>
          </main>
        </div>
      </div>

      {dragging && <div className="drop">{t('Drop an export: JSON, CSV or Markdown files', 'Отпустите экспорт: JSON, CSV или файлы Markdown', '拖放导出文件：JSON、CSV 或 Markdown')}</div>}
      {open && <Compare issue={open} articles={articles} onClose={() => setOpen(null)} />}
      {how && <HowItWorks model={model.split('/').pop() ?? model} onClose={() => setHow(false)} />}
    </>
  );
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'knowledge-base';
