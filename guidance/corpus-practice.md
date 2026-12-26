# 论文入库与阅读分诊

供整理文献库的研究者与 Agent 查阅。W 表示工作区根目录，key 是论文目录键。这里说明材料放在哪里、怎样保留来源和阅读取舍。选源见 `entryId=gent_lit_master_guide`，跨论文综合见 `entryId=gent_lit_wf_survey`。

## 一、落盘时机与位置

用 `dashbear-literature library list --root W` 查库。用 add 收录，import --from PATH --dry-run 预览。--group 指定已有普通组，缺组必须显式加 --create-group。首组决定位置，附加组只保存关联。批量归位可用 group add 结合 --ungrouped、--round 和 --query。

已有书目缺正文时，**先通过 `dashbear-literature add --root W --doi <DOI>` 在线补下并核验**（系统会自动识别缺正文并走补录流程，优先默认 `useSystemProxy=false` 直连校园网/机构 IP；不要跳过实测直接等人工）；确因验证拦截或无机构订阅而由人工下载的本地 PDF，再用 `library attach KEY --from PDF` 核验后托管；普通模式下外部引用断链可用 `library locate KEY --from PDF` 重连同摘要原件（专家模式禁用 `library locate`，统一使用 `library attach`）。确已实测受阻时用 `library check --out W/gaps.json` 交接已有回执证据和合法替代线索。

- **保留的论文**先核验身份，再用收录命令写入分配的文献库。目录为 `literature/papers/[<group>/]<key>/paper.pdf`。
- **纯试验样本**放在临时目录，避免混进语料统计。
- **暂时不确定的候选**随交付清单注明证据和缺口，正文复核通过后再收录。
- **已有语料**（文献管理软件、BibTeX、本地 PDF）：视为只读输入，导入记录并引用原路径，不搬迁、不改名用户的文件。

若 `library list` 返回 `looseFile`，该 PDF 尚未建档。分诊前执行 `dashbear-literature library prepare KEY --root W --json`，使用返回的 `directory` 读取 `paper.pdf` 并核对书目信息。禁止将报告写在共享目录。该命令只整理库内 PDF，不移动外部引用。

## 二、一篇论文一个目录（单篇论文定制化工作区）

```text
literature/papers/<group>/<key>/
  README.md         课题档案与跨 AI 交接账本（收录理由、引用点、分诊演变、问答与核查日志）
  paper.pdf         正文，排他写入，绝不覆盖
  record.json       名称、类别、关键信息、简介、轮次溯源、linkedRuns、readingHistory 与核验证据
  report-ai.md      仅 core 在通读后写的纯粹 AI 精读报告
  report-human.md   人类笔记 / 人工阅读报告（Agent 严格只读）
  extracts/         按需：可复用全文/表格/图表抽取缓存
  evidence/         按需：引文核验卡片与原文页码锚点
  history/          按需：report-ai.md 重大更新前快照备份
  tmp/              按需：临时解析缓存（不计入正式语料）
```

- **单篇闭环、双轴分工**：围绕单篇论文的精读、引文核验、提取与问答直接在论文文件夹内闭环（沉淀到 `README.md`、`extracts/`、`evidence/` 与 `report-ai.md`），无需仅为此单篇新建通用 Run；跨论文调研或涉及代码实验时，再在 `record.json.linkedRuns` 记录轻量引用。
- 存量旧论文目录没有 `README.md` 时零报错兼容；首次执行 `library triage` 时会自动冷启动创建轻量档案，已存在则只追加一行分诊记录。
- `<group>` 是可选的整理分层（例如按研究方向分文件夹），需要归类时才建，不预置固定分类；不建分组时直接放 `literature/papers/<key>/`。
- `<key>` 按强标识派生、一经写入不改名：DOI 优先，其次 arXiv 基础 ID，再次 PMID，最后标题兜底。预印本与正式版各自成 key，在 `record.json` 的 `related` 里互相登记。
- 发现同一 key 的不同正文时保留原件，先核对版本与身份，禁止覆盖。

## 三、类别、速览要点与论文总表（先扫大概再看要点）

为了让人和后续接手的 AI 都能「先扫大概、再看要点、最后决定精读哪几篇」，每次下载或登记长期保留的论文时，同步维护两层内容：

1. **单篇 `record.json` 速览要点（内容真值）**：
   - **类别 `category`** 只取一个主值：`foundational`（奠基）、`survey`（综述）、`mainstream`（主流演进）、`frontier`（前沿）、`baseline`（基线）、`counter`（反证与局限）、`background`（标准与背景）。类别是研究判断的一次性表达，用 `library annotate KEY --category 类别` 修改，不是需要每轮翻动的状态；
   - **主题分组 `group`** 与目录分层一致（未分组可留空）；
   - **核心要点 `summary`** 一到两句中文：写清解决什么问题、用什么方法、核心结论是什么；不照抄英文摘要，不堆形容词；
   - **关键词 `keywords`**（3–5 个领域标签）与 **可点击来源 `url`/`doi`/`arxivId`**（受阻未下载时在 `evidence` 注明受阻原因，确保用户和界面可直达原文页）；
   - **调研轮次溯源（入库一次写定，不反复翻动）**：
     - `surveyRound`：正整数（`1`、`2`、`3`…），标记这篇论文是在第几轮调研中入库的；
     - `discoveredVia`：发现途径，推荐取值 `keyword`（关键词检索）、`backward-ref`（后向参考文献）、`forward-cite`（前向施引文献）、`related-work`（精读论文 Related Work / Baseline 提取）、`manual`（手动收录）；
     - `discoveredFrom`：可选，来源锚点论文（如 `"BloomTree"` 或其 key）；
     - 保留发现途径和引用锚点，便于复核为何纳入这篇论文。
2. **课题论文总表 `literature/README.md`（速览快照，非成员资格登记表）**：
   - 每轮下载或入库收尾时，同步刷新 `literature/README.md` 的 `## 索引快照` 表格（列固定为：`主题 | 轮次 | 类别 | 论文 | 场馆/年份 | 核心要点 | 材料`），让下一次会话只需扫一份表就能看清全课题论文版图与轮次分布；
   - 该快照仅供速览便利，成员资格永远只看 `literature/papers/` 目录；删掉或滞后时可随时由 `dashbear-literature library sync --root W` 或管理台「按当前扫描刷新总表」一键重建。

## 四、记录一次明确的阅读取舍

`category` 描述论文在领域中的角色，`reading.depth` 记录它对当前问题的价值。两者独立。例如一篇奠基论文可能只用于说明背景，一篇反例却可能直接决定实验设计。旧记录没有决定时显示 `untriaged`，即使目录有报告也不推断。

先查看题名、摘要与当前问题，依据所需证据明确选择。使用 `dashbear-literature library triage KEY --root W --depth skim --note "提供术语定义，未评测目标平台"` 记录取舍。直接指定 KEY 或重复传不同的 --key 时须给 --depth。也可单用 --from 读取非空 JSON 数组，每项为键字符串或带 key 的对象，缺 depth 须用 --depth 补齐，禁止重复键。详见 `dashbear-literature schema library triage`。命令整体替换 record.json 中的 reading，自动记录 decidedAt，可用 --note 标明理由和证据，重分诊未提供时不保留旧值。分组不改变阅读决定，分诊不改变入库轮次。

- `core` 支撑核心主张、直接对照或关键反证。执行 `entryId=gent_lit_wf_deep_read`。
- `skim` 只需背景信息，`excluded` 与问题无关。只在 summary 或 reading.note 留一句话说明用途或排除理由，不写精读报告。

用 `dashbear-literature library list --root W --locator-missing` 补查遗漏。分诊表达一次取舍，理由变化时可显式修订。目录里的可选文件无需凑齐，原件、人工笔记与历史报告均应保留。
