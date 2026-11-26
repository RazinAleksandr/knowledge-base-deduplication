<p align="center">
  <img src="docs/img/banner-zh.jpg" alt="Helplint — 在 AI 客服之前，找出帮助中心里的矛盾" width="100%">
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.ru.md">Русский</a> · <b>简体中文</b>
</p>

<p align="center">
  <a href="https://razinaleksandr.github.io/helplint/?lang=zh"><img src="https://img.shields.io/badge/在线演示-打开-6e56cf?style=flat-square" alt="在线演示"></a>
  <a href="https://github.com/RazinAleksandr/helplint/releases/latest"><img src="https://img.shields.io/github/v/release/RazinAleksandr/helplint?style=flat-square&label=版本&color=15131f" alt="版本"></a>
  <a href="https://github.com/RazinAleksandr/helplint/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/RazinAleksandr/helplint/ci.yml?branch=main&style=flat-square&label=测试" alt="测试"></a>
  <img src="https://img.shields.io/badge/Zendesk%20%C2%B7%20Intercom%20%C2%B7%20Freshdesk%20%C2%B7%20Markdown-支持-f0750f?style=flat-square" alt="Zendesk · Intercom · Freshdesk · Markdown">
  <img src="https://img.shields.io/badge/运行于-浏览器-1f9d6a?style=flat-square" alt="浏览器内运行">
  <a href="LICENSE"><img src="https://img.shields.io/badge/许可证-MIT-22C55E?style=flat-square" alt="MIT"></a>
</p>

<p align="center">
  <b>AI 客服的水平取决于你的帮助中心。</b><br>
  两篇文章说法不一——一篇写 14 天可退款，另一篇写 30 天——机器人会随便选一篇，客户就得到错误答案。<br>
  Helplint 在你的设备上找出整个知识库中的矛盾与重复，并在发布前检查草稿。
</p>

<p align="center">
  <a href="https://razinaleksandr.github.io/helplint/?lang=zh"><b>▶ 打开在线演示</b></a> &nbsp;·&nbsp; 也可以粘贴你的 Zendesk 帮助中心网址
</p>

<p align="center">
  <img src="docs/img/demo-zh.gif" width="880" alt="并排查看矛盾、知识库地图以及发布前的草稿检查">
</p>

---

## 为什么

- **AI 客服厂商自己也这么说。** Fin 文档：*“如果多篇文章对同一主题的描述不同，Fin 可能在不同时间选用不一致的来源。”* Zendesk：*“删除重复文章和相互矛盾的信息。”* Salesforce：*“你的代理只能和它检索到的内容一样好。”*
- **帮助中心跟不上。** 61% 的客服负责人积压了待修改的文章，超过三分之一没有更新过时文章的正式流程（Gartner，2024）。
- **资金正流向读取帮助中心的 AI 代理。** Salesforce 以 36 亿美元收购 Fin（2026）；Sierra 与 Decagon 估值分别超过 150 亿与 45 亿美元。它们都依据你已有的知识库作答。
- **客服知识管理的标准实践 KCS 认为，重复文章“比啰嗦的文章更严重”**，并要求*保存前先搜索*。Helplint 就是自动化的这一步。

<sub>来源：Fin、Zendesk 与 Salesforce 帮助文档；Gartner 2024-12-09 新闻稿；Salesforce、TechCrunch 与 Decagon 公告；KCS v6 实践指南。链接见 <a href="docs/MARKET.md">docs/MARKET.md</a>。</sub>

## 功能

|  |  |
|---|---|
| ⚔️ **矛盾，附引文** | 陈述不同事实的文章对——价格、限额、期限、设置位置——矛盾的句子并排显示。 |
| 🧩 **重复组** | 回答同一问题的文章归为一组，并建议保留哪篇。能区分真正的重复与仅主题相近的文章。 |
| ✍️ **发布前检查** | 粘贴草稿，看它是否已以其他标题存在。在 CI 中，GitHub Action 会在每个 pull request 上检查。 |
| 🔗 **任意来源** | 粘贴公开的 **Zendesk** 帮助中心网址，或上传 Zendesk、Intercom、Freshdesk 导出文件、CSV、Markdown 文件夹。 |
| 🗺️ **知识地图** | 每篇文章按语义定位；重复与矛盾以连线表示。 |
| 🔒 **默认私密** | 向量在浏览器中计算。只有你启动 AI 审核时，文章才会发送给大模型——使用你自己的 Claude 或 OpenAI 密钥。 |
| 📏 **准确率可验证** | 在已知问题的帮助中心上测得的结果已公开，包括漏报：[docs/EVAL.md](docs/EVAL.md)。 |

## 细看

| 并排查看矛盾 | 重复：保留哪一篇 |
| --- | --- |
| ![矛盾](docs/img/compare-zh.jpg) | ![重复组](docs/img/compare-dup-zh.jpg) |
| **知识库地图** | **发布前检查草稿** |
| ![地图](docs/img/map-zh.jpg) | ![草稿检查](docs/img/draft-zh.jpg) |

## 工作原理

1. **读取**帮助中心：公开 Zendesk 网址（其 API 允许浏览器访问）或导出文件。HTML 与 Markdown 会清洗为纯文本。
2. **在本机生成向量。** 一个小型多语言模型在浏览器中运行（Web Worker、WebGPU 或 WASM），覆盖标题、全文与段落。
3. **查找候选对**：在三个层级上计算余弦相似度，并结合词语重合度，找出遗留在其他目录的副本。
4. **判定（可选）。** 使用你自己的密钥，大模型为每一对打上标签——*矛盾、重复、主题相近*或*不同*——并给出理由、矛盾引文以及建议保留的文章。

**准确率**（演示帮助中心：161 篇文章，20 对重复、12 处矛盾、20 对相似但*不*重复的文章）：

| | 矛盾召回 | …其中正确 | 重复召回 | …其中正确 | 相似文章被判为重复 |
|---|---|---|---|---|---|
| 仅相似度（浏览器内） | 67% | 62% | 36% | 83% | 0 / 20 |
| + AI 审核（Claude Haiku 5.5） | **92%** | **73%** | **93%** | **100%** | **0 / 20** |

<sub>按文章对计算的召回率与精确率；审核全部 276 个候选对花费 0.15 美元。阈值在同一数据上调优，因此数字偏乐观。</sub>

完整方法、逐对漏报与误报：[docs/EVAL.md](docs/EVAL.md)。

## 使用方式

**在浏览器中** —— [打开在线演示](https://razinaleksandr.github.io/helplint/?lang=zh)，粘贴你的 Zendesk 帮助中心网址，或把导出文件拖到页面上。

**命令行** —— 扫描文档文件夹、导出文件或帮助中心：

```bash
git clone https://github.com/RazinAleksandr/helplint.git && cd helplint && npm install
node cli/helplint.mjs scan ./docs                                   # Markdown 文件夹
node cli/helplint.mjs scan https://help.example.com --format markdown --out report.md
node cli/helplint.mjs check docs/new-article.md --against ./docs --fail-on any
ANTHROPIC_API_KEY=… node cli/helplint.mjs scan ./docs --llm anthropic   # 同时查找矛盾
```

**在 CI 中** —— 检查每个改动文档的 pull request（[docs/github-action.md](docs/github-action.md)）：

```yaml
- uses: RazinAleksandr/helplint@v1
  with:
    path: docs
    mode: changed      # 只检查本 PR 修改的 Markdown 文件
    fail-on: conflict
    comment: true      # 在 PR 中发布一条评论，每次推送时更新
```

**格式**：Zendesk（`{ articles }`）、Intercom（`{ data }`）、Freshdesk 文章（扁平或 分类 → 文件夹 → 文章 层级）、任意含标题与正文的 JSON 数组、带表头的 CSV、Markdown/MDX 文件（标题取自 front matter 或第一个标题）。

## 对比

|  | Helplint | 单一平台内置（如 Fin Recommendations、Document360） | 重复检测工具（如 Guru、ServiceNow） |
|---|---|---|---|
| 矛盾并附引文 | ✅ | ✅ | — |
| 跨平台与 Markdown | ✅ | 仅限自家内容 | 仅限自家内容 |
| 全量知识库，无上限 | ✅ | 有上限（如每周 20 条；每月 1 次扫描） | 有上限 |
| 检查草稿与 pull request | ✅ | 部分 | — |
| 本地运行，开源 | ✅ MIT | — | — |

<sub>依据 2026 年 11 月的厂商文档；详情与链接见 <a href="docs/MARKET.md">docs/MARKET.md</a>。</sub>

## 路线图

- [ ] 带认证的连接器：私有 Zendesk、Intercom、Confluence、Notion
- [ ] 定期扫描，新文章与旧文章矛盾时提醒
- [ ] Zendesk 应用：在编辑器内检查草稿
- [ ] 与发布说明及产品更新日志对比矛盾
- [ ] 公开基准：公开帮助中心自相矛盾的频率

## 历史

Helplint 起源于 2025 年的一个 Python 服务（OpenAI 向量、Annoy、GPT 文章对分类），保存在 [`legacy/`](legacy)。2026 年的重构把它搬进浏览器并使用本地向量，加入矛盾检测、草稿检查、命令行工具与 GitHub Action，并仍可读取旧服务的 JSON 格式。

## 许可证

[MIT](LICENSE) © Aleksandr Razin。演示帮助中心（[`data/demo/`](data/demo)）为虚构内容，采用 CC0。
