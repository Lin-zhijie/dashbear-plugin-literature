# 文献调研 → 核心精读 → 立项选题 Playbook

本 Playbook 面向**从零调研一个研究方向、持续多轮补库、精读核心锚点并落到课题立项/选题判断**的端到端文献任务。具体工具参数与学科顶会列表不在此重复，按需配合总指南 `gent_lit_master_guide`、学科方向子包 `gent_lit_dir_*` 与精读落盘规范 `gent_lit_corpus_practice` 使用。

---

## 适用与例外

- **何时读本 Playbook**：准备开展系统性文献调研、多轮引文补库、跨论文技术路线对比简报，或基于文献证据完成立项选题与研究空白论证。
- **何时跳过**：
  - 仅核对单篇论文 DOI / BibTeX 或下载已知单篇 PDF：直接调用 `literature_resolve` / `dashbear-literature add`。
  - 已经明确锁定 1 篇或多篇论文、只需通读正文写精读报告：直接读 `gent_lit_wf_deep_read`（单篇与批量论文精读 Playbook）。

---

## 5 步推进路线与执行约束

### 第 1 步：复用已有文献库，先盘点再动手
- **动作**：动手检索或下载前，先调用 `literature_corpus` 或运行 `dashbear-literature library list --root W --json`（必要时加 `--pending-downloads`），摸清工作区 `literature/papers/**` 已收录论文、分组结构、已有调研轮次与缺失材料（缺 PDF、未核验、缺 `report-ai.md`）。
- **约束**：
  - 用户已有的本地文献库（Zotero / BibTeX / 文件夹 PDF）视为只读输入，用 `dashbear-literature import --root W --from PATH --dry-run` 预筛并按原路径引用，不重复下载、不搬迁改名原件。
  - 已在库中且身份已核验的论文直接复用，缺精读的补写 `report-ai.md`，不在新 Run 中复制 PDF 副本。

### 第 2 步：多源正交检索与引文滚雪球（多轮收敛）
- **动作**：
  1. 先按课题学科读取对应顶会顶刊子包（`gent_lit_dir_cs` / `gent_lit_dir_ic` / `gent_lit_dir_netcomm` / `gent_lit_dir_neural_networks`），确认权威场馆、常用别名与首选检索源。
  2. **第 1 轮广谱摸底**：构造正交关键词簇（问题定义、主流路线、反证/评测基准），调用 `literature_search` 多源轻量摸底 → `literature_normalize` → `literature_audit(dedupe)` 去重 → 对高信号候选执行 `dashbear-literature add --root W --input selected.json` 收录落盘，在 `record.json` 中一次写定 `surveyRound: 1`、`discoveredVia: "keyword"`、`category` 与中文 `summary`，并刷新 `literature/README.md`。
  3. **第 2+ 轮引文滚雪球**：从第 1 轮选出 3–8 篇高契合锚点，批量调用 `literature_citations(seeds=[...], direction="both")`（附带本地 `pdfPath` 防外部 API 限流），聚合 `coCitations` 多锚点共引榜 + 第 3 步精读提取的「关键工作与对照基线」，先经已有库查重再定向补齐 `surveyRound: 2+`（标注 `backward-ref` / `forward-cite` / `related-work` 与 `discoveredFrom`），直到主要流派与争议形成引用闭环。
- **约束**：
  - 区分来源故障与真实零结果：`rate_limited` / `timeout` / `unavailable` 必须单列报告，绝不冒充“无相关研究”。
  - 受验证码、付费墙或机构权限阻断的论文，用 `--metadata-only` 登记可点击链接与受阻原因，绝不绕过限制。
  - 每轮调研在当前课题 Run 的 `docs/` 下只产出一份该轮调研报告，写清检索式/锚点、来源状态、纳排结论与遗留缺口。

### 第 3 步：分层漏斗筛选与核心精读落盘 `report-ai.md`
- **动作**：
  - 严格执行三级阅读漏斗：标题与场馆初筛（百篇级 → 几十篇）→ 摘要与核心结论精筛（几十篇 → 十几篇）→ 挑选 3–8 篇关键奠基、直接基线与竞争前沿进入全文精读。
  - 对进入精读的论文，如列表显示 `looseFile` 先运行 `dashbear-literature library prepare KEY --root W --json` 建立独立论文目录；通读正文核心方法、实验表格与局限后，在各自目录写入唯一一份连贯因果叙事的 `report-ai.md`（含「关键工作与对照基线提取」表与「待查问题」，详细步骤见 `gent_lit_wf_deep_read`）。
- **约束**：
  - 未通读正文严禁生成 `report-ai.md`（仅看摘要的条目只写 `record.json.summary`）。
  - `report-human.md` 对 AI 严格只读，绝不覆盖、改写或追加。
  - 每轮调研收尾时主动提示用户：① 可先精读本轮核心锚点再发起下一轮引文补库；② 全文精读高度独立且耗 token，可交给高性价比模型批量精读落盘后再回到主线综合。

### 第 4 步：撰写跨论文分歧与路线对比简报（`literature/briefings/`）
- **动作**：基于已核验精读的 `report-ai.md`（而非拼接英文摘要），将领域主线演进、竞争技术路线对比矩阵、核心学术分歧与实验口径差异、反面证据与失败案例汇总落盘到 `<工作区>/literature/briefings/<slug>.md`。
- **约束**：
  - 简报中每篇关键论文须核对是否已收录于语料库，标明全文已精读 / 仅元数据 / 受阻未获取，以及实验平台、数据集与指标口径差异。
  - 不把不同平台的引用数相加，不回避反证与各路线的代价短板。

### 第 5 步：回到课题 Run 做出立项与选题判断
- **动作**：回到主干课题 Run 的 `README.md` 与方案文档中，**引用** `literature/papers/...` 与 `literature/briefings/<slug>.md` 的长期资产路径（只引用不复制 PDF），将文献证据转化为面向本课题的可执行判断：
  1. 现有路线在何种具体约束下卡死（给出现有论文与实验口径证据）；
  2. 拟选切入点与核心假设（明确与最强基线的首次分歧点）；
  3. 主要竞争路线风险、待验证前提与下一步最小验证实验或架构设计。
- **约束**：区分“文献已证实的事实”与“本课题待验证的假设”，不把检索盲区或未下文献当成“领域空白”。

---

## 交付前 3 问自查

1. **查全与诚实性**：是否先复用了已有文献库、覆盖了经典奠基 + 主流演进 + 近 1–2 年前沿 + 反证/局限，并把限流/超时/受阻未获取文献与真实零结果清楚分开？
2. **资产落盘与精读真度**：核心锚点是否均已通读正文落盘到各自的 `report-ai.md`（无摘要占位、无电报体、未触碰 `report-human.md`），且跨论文分歧与路线矩阵已写入 `literature/briefings/`？
3. **立项判断可核查性**：最终选题/立项结论是否直接指向具体的语料路径与实验口径对比，而非泛泛而谈，并明确列出了剩余检索盲区与下一步行动？
