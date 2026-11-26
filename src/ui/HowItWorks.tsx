import { useEffect } from 'react';
import { t } from '../i18n.ts';

const REPO = 'https://github.com/RazinAleksandr/helplint';

export function HowItWorks({ model, onClose }: { model: string; onClose(): void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const steps = [
    [
      t('Read the knowledge base', 'Читаем базу знаний', '读取知识库'),
      t('Public Zendesk help centers by URL; exports from Zendesk, Intercom, Freshdesk; CSV; Markdown folders. HTML and Markdown are cleaned to text.', 'Публичные справочные центры Zendesk по адресу; экспорты Zendesk, Intercom, Freshdesk; CSV; папки Markdown. HTML и Markdown очищаются до текста.', '通过网址读取公开的 Zendesk 帮助中心；支持 Zendesk、Intercom、Freshdesk 导出，CSV 与 Markdown 文件夹。HTML 与 Markdown 会被清洗为纯文本。'),
    ],
    [
      t('Embed every article on your device', 'Векторизуем статьи на вашем устройстве', '在本机生成向量'),
      t(`A small embedding model (${model}) runs in your browser — titles, full texts and passages. Nothing is uploaded.`, `Небольшая модель эмбеддингов (${model}) работает в браузере — заголовки, полные тексты и фрагменты. Ничего не загружается на сервер.`, `一个小型向量模型（${model}）在浏览器中运行，覆盖标题、全文与段落。不上传任何数据。`),
    ],
    [
      t('Find candidate pairs', 'Находим пары-кандидаты', '查找候选对'),
      t('Cosine similarity across all three levels, plus word overlap to catch copies left in another folder.', 'Косинусное сходство по всем трём уровням и пересечение слов — чтобы ловить копии, забытые в другой папке.', '在三个层级上计算余弦相似度，并结合词语重合度，找出遗留在其他目录中的副本。'),
    ],
    [
      t('Let an LLM decide (optional)', 'LLM выносит вердикт (по желанию)', '由大模型判定（可选）'),
      t('With your own Claude or OpenAI key, each pair is labelled duplicate, conflict, similar topic or different — with a reason, the contradicting quotes and which article to keep.', 'С вашим ключом Claude или OpenAI каждая пара получает метку: дубликат, противоречие, похожая тема или разные — с объяснением, цитатами противоречий и подсказкой, какую статью оставить.', '使用你自己的 Claude 或 OpenAI 密钥，每一对都会被标记为重复、矛盾、主题相近或不同，并给出理由、矛盾引文以及建议保留哪篇。'),
    ],
  ];
  return (
    <>
      <div className="drawer-bg" onClick={onClose} />
      <aside className="drawer">
        <button className="btn ghost" style={{ float: 'right' }} onClick={onClose}>
          ✕
        </button>
        <h2>{t('How Helplint works', 'Как работает Helplint', 'Helplint 的工作原理')}</h2>
        <p>
          {t(
            'AI support agents answer from your help center. When two articles say the same thing differently — or contradict each other — the bot picks one at random and your customers get the wrong answer.',
            'ИИ-агенты поддержки отвечают по вашей базе знаний. Когда две статьи говорят одно и то же по-разному — или противоречат друг другу, — бот выбирает любую, и клиент получает неверный ответ.',
            'AI 客服代理依据你的帮助中心作答。当两篇文章用不同方式讲同一件事——或彼此矛盾——机器人会随机采用其一，客户就会得到错误答案。',
          )}
        </p>
        <div className="steps">
          {steps.map(([h, p], i) => (
            <div className="step" key={i}>
              <b className="n">{i + 1}</b>
              <div>
                <b>{h}</b>
                <p style={{ margin: '2px 0 0' }}>{p}</p>
              </div>
            </div>
          ))}
        </div>
        <h3>{t('Privacy', 'Приватность', '隐私')}</h3>
        <p>
          {t(
            'Everything runs in your browser. Your API key and article texts go only to the LLM provider you choose, and only when you start a review.',
            'Всё работает в браузере. Ключ и тексты статей уходят только выбранному провайдеру LLM и только когда вы запускаете проверку.',
            '一切都在浏览器中运行。只有在你启动审核时，API 密钥与文章内容才会发送给你选择的大模型服务商。',
          )}
        </p>
        <h3>{t('Accuracy', 'Точность', '准确性')}</h3>
        <p>
          {t('Measured on a help center with known duplicates and conflicts — numbers, misses and false alarms are published:', 'Измерено на справочном центре с заранее известными дубликатами и противоречиями — цифры, пропуски и ложные срабатывания опубликованы:', '在已知重复与矛盾的帮助中心上测量——数字、漏报与误报均已公开：')}{' '}
          <a href={`${REPO}/blob/main/docs/EVAL.md`} target="_blank" rel="noreferrer">
            docs/EVAL.md
          </a>
        </p>
        <h3>{t('Open source', 'Открытый код', '开源')}</h3>
        <p>
          <a href={REPO} target="_blank" rel="noreferrer">
            {REPO.replace('https://', '')}
          </a>{' '}
          · {t('also a command-line tool and a GitHub Action for docs in a repository.', 'также утилита командной строки и GitHub Action для документации в репозитории.', '另有命令行工具与适用于仓库文档的 GitHub Action。')}
        </p>
      </aside>
    </>
  );
}
