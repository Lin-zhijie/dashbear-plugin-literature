import type { LiteratureCorpusEntry, LiteratureCorpusScan } from "../domain/literature-corpus.js";

const CATEGORY_LABELS: Record<string, string> = {
  foundational: "奠基",
  survey: "综述",
  mainstream: "主流",
  frontier: "前沿",
  baseline: "基线",
  counter: "反证",
  background: "背景",
};

function escapeCell(value: unknown): string {
  return String(value ?? "")
    .replace(/\r?\n+/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

function relativePaperLink(entry: LiteratureCorpusEntry): string {
  const dir = String(entry.directory ?? "").replaceAll("\\", "/").replace(/^literature\//i, "");
  if (entry.looseFile) return [...dir.split("/"),entry.looseFile].map(encodeURIComponent).join("/");
  return dir.split("/").map(encodeURIComponent).join("/") + "/";
}

function formatMaterials(entry: LiteratureCorpusEntry): string {
  const tags: string[] = [];
  if (entry.files?.pdf) tags.push("PDF");
  else tags.push("无正文");
  if (entry.files?.aiReport) tags.push("AI报告");
  if (entry.files?.humanReport) tags.push("人类笔记");
  return tags.join(" · ");
}

function formatDate(input?: string): string {
  if (typeof input === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input)) return input;
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function buildLiteratureSnapshotSection(scan: Partial<LiteratureCorpusScan> | undefined, dateStr?: string): string {
  const counts = scan?.counts ?? { entries: 0, withPdf: 0, withAiReport: 0, withHumanReport: 0, withoutRecord: 0 };
  const entries = Array.isArray(scan?.entries) ? scan.entries : [];
  const rounds = Array.isArray(scan?.rounds) ? scan.rounds : [];
  const today = formatDate(dateStr);
  const roundSummary = rounds.length > 0
    ? ` · 轮次分布：${rounds.map(r => `R${r.round}(${r.entries})`).join(" / ")}`
    : "";
  const lines = [
    `## 索引快照（${today}）`,
    "",
    `当前共 ${counts.entries ?? entries.length} 篇 · 有正文 ${counts.withPdf ?? 0} · AI 报告 ${counts.withAiReport ?? 0} · 人类笔记 ${counts.withHumanReport ?? 0}${roundSummary}。下列快照仅作快速扫读便利，权威信息以 \`dashbear-literature corpus\` 扫描或目录内容为准。`,
    "",
  ];
  if (entries.length === 0) {
    lines.push("当前语料目录为空；在 `literature/papers/` 下新增论文目录后即可扫描呈现。");
    return lines.join("\n");
  }
  lines.push("| 主题 | 轮次 | 类别 | 论文 | 场馆/年份 | 核心要点 | 材料 |");
  lines.push("|---|---|---|---|---|---|---|");
  for (const entry of entries) {
    const group = escapeCell((entry.groupNames ? entry.groupNames.join("、") : entry.group) || "未分组");
    const roundNum = entry.provenance?.surveyRound;
    const roundCell = typeof roundNum === "number" && Number.isInteger(roundNum) && roundNum > 0 ? `R${roundNum}` : "—";
    const category = escapeCell((entry.category && CATEGORY_LABELS[entry.category]) || "未分类");
    const title = escapeCell(entry.name || entry.key);
    const link = relativePaperLink(entry);
    const titleCell = link ? `[${title}](${link})` : title;
    const venueYear = escapeCell([entry.keyInfo?.venue, entry.keyInfo?.year].filter(Boolean).join(" ") || "—");
    const summary = escapeCell(entry.summary || "尚无简介");
    const materials = escapeCell(formatMaterials(entry)+(entry.reference ? " · 外部引用" : ""));
    lines.push(`| ${group} | ${roundCell} | ${category} | ${titleCell} | ${venueYear} | ${summary} | ${materials} |`);
  }
  return lines.join("\n");
}

function defaultLiteratureReadmeTemplate(snapshotSection: string): string {
  return [
    "# 文献库（literature）",
    "",
    "本目录保存工作区内的论文正文、规范记录、单篇精读报告与跨论文报告。成员资格只看磁盘位置，随时可按扫描重建索引。",
    "",
    "## 结构",
    "",
    "```text",
    "literature/",
    "├── README.md                本索引与约定（可随时按扫描重建）",
    "├── papers/                  论文与阅读产物；可按需建主题分组",
    "│   └── <group>/<key>/       一篇论文一个目录（group 可省略，直接 papers/<key>/）",
    "│       ├── paper.pdf        正文，排他写入、绝不覆盖",
    "│       ├── record.json      名称、类别、关键信息、简介、轮次溯源与核验证据",
    "│       ├── report-ai.md     AI 精读报告（因果解读 + 关键工作与对照基线提取 + 待查问题）",
    "│       └── report-human.md  人类笔记 / 人工阅读报告（Agent 只读）",
    "├── briefings/               报告与方法对比矩阵（可选）",
    "├── exports/                 可选导出（BibTeX / RIS），随时可重建",
    "└── qa-failed/               历史错配样本（可选），新下载核验失败不保留 PDF",
    "```",
    "",
    "## 约定",
    "",
    "- **成员资格只看位置**：`papers/` 下有没有这篇的目录；没有登记表，也没有\"待提升\"之类的状态。",
    "- **key 稳定**：DOI 优先，其次 arXiv 基础 ID，再次 PMID，最后标题兜底；一经写入不改名，分组之间移动也不改。",
    "- **内容与事实分离**：名称、类别、关键信息、简介来自 `record.json`；文件存在性、字节数、哈希、核验状态与缺失项由扫描推导。",
    "- **收录** 用 `dashbear-literature add` 或 `import` 自动分配位置。已有书目补正文用 `library attach`，低层 `download` 需指定 `--output`，不得覆盖已有文件。",
    "- **分组** 按 papers 下的多层文件夹识别，额外关联与智能规则保存在 `groups.json`。散放 PDF 在分诊前用 `library prepare` 建档。外部引用可用 `library locate` 重新定位。",
    "- **类别只取一个主值**：foundational（奠基）、survey（综述）、mainstream（主流）、frontier（前沿）、baseline（基线）、counter（反证）、background（背景）。",
    "- 用 `library triage` 在 record.json 记录阅读取舍。仅 core 精读，skim 和 excluded 只留一句话定位。缺口由扫描推导，人工笔记可选。",
    "- **正文不进 git**：`papers/**/*.pdf` 与 `qa-failed/` 建议纳入 `.gitignore`；记录和报告可进版本库。",
    "",
    snapshotSection,
    "",
    "## 一级资产",
    "",
    "| 资产 | 用途 |",
    "|---|---|",
    "| [papers/](papers/) | 每篇论文一个目录：正文、record.json、AI 报告与人工报告 |",
    "| [briefings/](briefings/) | 报告与方法对比矩阵 |",
    "| [exports/](exports/) | 可选引用导出，随时重建 |",
    "| [qa-failed/](qa-failed/) | 历史样本（可选），不计入语料 |",
    "",
  ].join("\n");
}

export function syncLiteratureReadmeContent(
  existingContent: string | undefined,
  scan: Partial<LiteratureCorpusScan> | undefined,
  dateStr?: string,
): string {
  const snapshotSection = buildLiteratureSnapshotSection(scan, dateStr);
  const raw = typeof existingContent === "string" ? existingContent.replace(/\r\n/g, "\n") : "";
  if (!raw.trim()) {
    return defaultLiteratureReadmeTemplate(snapshotSection);
  }
  const snapshotHeadingRe = /^##\s+索引快照[^\n]*$/m;
  const match = snapshotHeadingRe.exec(raw);
  if (match) {
    const before = raw.slice(0, match.index).replace(/\s+$/, "");
    const afterStart = match.index + match[0].length;
    const rest = raw.slice(afterStart);
    const nextHeadingMatch = /\n(?=##\s+)/.exec(rest);
    const after = nextHeadingMatch ? rest.slice(nextHeadingMatch.index + 1) : "";
    return after
      ? `${before}\n\n${snapshotSection}\n\n${after.replace(/^\n+/, "")}`
      : `${before}\n\n${snapshotSection}\n`;
  }
  const assetsHeadingRe = /^##\s+一级资产\s*$/m;
  const assetsMatch = assetsHeadingRe.exec(raw);
  if (assetsMatch) {
    const before = raw.slice(0, assetsMatch.index).replace(/\s+$/, "");
    const after = raw.slice(assetsMatch.index);
    return `${before}\n\n${snapshotSection}\n\n${after}`;
  }
  return `${raw.replace(/\s+$/, "")}\n\n${snapshotSection}\n`;
}
