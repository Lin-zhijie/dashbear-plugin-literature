# 文献调研 → 核心精读 → 立项选题 Playbook

本 Playbook 面向**从零调研一个研究方向、持续多轮补库、精读核心锚点并落到课题立项/选题判断**的端到端文献任务。具体工具参数与学科顶会列表不在此重复，按需配合总指南 `gent_lit_master_guide`、学科方向子包 `gent_lit_dir_*` 与分诊与入库规范 `gent_lit_corpus_practice` 使用。

---

## 适用与例外

- **何时读本 Playbook**：准备开展系统性文献调研、多轮引文补库、跨论文技术路线对比简报，或基于文献证据完成立项选题与研究空白论证。
- **何时跳过**：
  - 仅核对单篇论文 DOI / BibTeX 或下载已知单篇 PDF：直接调用 `dashbear-literature resolve` / `dashbear-literature add`。
  - 已分诊为 core、只需精读：直接读 `gent_lit_wf_deep_read`（单篇与批量论文精读 Playbook）。

---

## 5 步推进路线与执行约束

### 第 1 步：复用已有文献库，先盘点再动手
- **动作**：动手检索或下载前，运行 `dashbear-literature library list --root W --json`（必要时加 `--pending-downloads`），摸清工作区 `literature/papers/**` 已收录论文、分组结构、已有调研轮次与缺失材料（缺 PDF、未核验、core 缺 `report-ai.md`）。对已入库但缺正文且 `record.json` 无 `evidence.downloadStatus`（前轮未曾实测）或仅遇偶发 404/超时的条目，直接重跑 `dashbear-literature add --root W --doi <DOI>` 尝试在线补下。
- **约束**：
  - **仅执行 `library list` 扫一眼目录不算完成调研**：若现有库未覆盖当前细分子方向（或遇到创新性瓶颈、准备立项/投稿），必须立即进入第 2–3 步实质补库并精读核心原文，严禁绕开文献插件只靠网页短摘要推进科研。
  - 已核验正文直接复用。导入、分组与补正文见 `entryId=gent_lit_corpus_practice`。

### 第 2 步：多源正交检索与引文滚雪球（多轮收敛）
- **动作**：
  1. 先按课题学科读取对应顶会顶刊子包（`gent_lit_dir_cs` / `gent_lit_dir_ic` / `gent_lit_dir_netcomm` / `gent_lit_dir_neural_networks`），并查阅 `gent_lit_platform_observations` 了解当前本机校园网直连对各出版平台（尤其是 IEEE Xplore / Springer / 中文核心期刊）的实测可达性。
  2. **第 1 轮广谱摸底**：构造正交关键词簇（问题定义、主流路线、反证/评测基准），调用 `dashbear-literature search` 多源轻量摸底 → `dashbear-literature normalize` → `dashbear-literature audit dedupe` 去重 → 对高信号候选执行 `dashbear-literature add --root W --input W/selected.json` 在线收录落盘（`add` 默认自动执行下载、DOI 回退与身份核验，不要对拟重点评估或 `core` 论文加 `--metadata-only` 或手写 `record.json` 跳过下载），在 `record.json` 中一次写定 `surveyRound: 1`、`discoveredVia: "keyword"`、`category` 与中文 `summary`，并刷新 `literature/README.md`。
  3. **第 2+ 轮引文滚雪球**：从第 1 轮按第 3 步选出 core 锚点，批量调用 `dashbear-literature citations --input W/seeds.json --direction both`（附带本地 `pdfPath` 防外部 API 限流），聚合 `coCitations` 多锚点共引榜 + 第 3 步精读提取的「关键工作与对照基线」，先经已有库查重再定向补齐 `surveyRound: 2+`（标注 `backward-ref` / `forward-cite` / `related-work` 与 `discoveredFrom`），直到主要流派与争议形成引用闭环。
- **约束**：
  - 按 `entryId=gent_lit_master_guide` 判读来源回执；**严禁未经 `add`/`download` 实测就凭“非 OA / 付费墙”先验放弃 IEEE/Springer 等订阅源**，只有实测确实受阻（并留下 `evidence.manifest` 回执）才保留链接与缺口。

  - 每轮交付一份调研报告，写清检索式、锚点、来源状态、纳排结论与遗留缺口。

### 第 3 步：按问题分诊，精读核心论文

从题名、场馆、摘要和关键图表判断每篇与目标主张的关系。按 `entryId=gent_lit_corpus_practice` 用 `library triage` 明确决定。skim 与 excluded 只留一句话定位。只有 core 按 `entryId=gent_lit_wf_deep_read` 核验、通读并写 `report-ai.md`。受阻条目保留缺口，不能用摘要补位。

根据核心论文中提取的对照工作回到第 2 步。若新证据反复指向已有锚点、竞争路线与分歧已能解释，才收束检索。受限来源和未解决的 corePending 要随结论交接。

### 第 4 步：撰写跨论文分歧与路线对比简报（`literature/briefings/`）
- **动作**：基于已核验精读的 `report-ai.md`（而非拼接英文摘要），将领域主线演进、竞争技术路线对比矩阵、核心学术分歧与实验口径差异、反面证据与失败案例汇总写到分配的简报交付位置。需要在库中保留时使用 `W/literature/briefings/<slug>.md`。
- **约束**：
  - 简报中每篇关键论文须核对是否已收录于语料库，标明全文已精读 / 仅元数据 / 受阻未获取，以及实验平台、数据集与指标口径差异。
  - 不把不同平台的引用数相加，不回避反证与各路线的代价短板。

### 第 5 步：用证据说明哪些方向值得进一步研究
- **动作**：用 DOI、原文页码与所交付的证据位置支持判断。区分可复现的数据、作者的解释和自己的推论，逐项回答下面的问题。
  1. 现有路线在何种具体约束下卡死（给出现有论文与实验口径证据）；
  2. 拟选切入点与核心假设（明确与最强基线的首次分歧点）；
  3. 主要竞争路线风险、待验证前提与下一步最小验证实验或架构设计。
- **约束**：区分“文献已证实的事实”与“本课题待验证的假设”，不把检索盲区或未下文献当成“领域空白”。

---

## 交付前 3 问自查

1. **查全与诚实性**：是否先复用了已有文献库、覆盖了经典奠基 + 主流演进 + 近 1–2 年前沿 + 反证/局限，并把限流/超时/受阻未获取文献与真实零结果清楚分开？
2. **资产落盘与精读真度**：核心锚点是否均已通读正文落盘到各自的 `report-ai.md`（无摘要占位、无电报体、未触碰 `report-human.md`），且跨论文分歧与路线矩阵已交付？
3. **立项判断可核查性**：最终选题/立项结论是否直接指向具体的语料路径与实验口径对比，而非泛泛而谈，并明确列出了剩余检索盲区与下一步行动？
