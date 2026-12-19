import { z } from "zod";
import type { literatureOperations } from "../mcp/literature-tools.js";

const scopes = "root library";
const metadata =
  "doi title year pmid arxivId url summary category surveyRound discoveredVia discoveredFrom discoveredInRun";
const ingest = scopes + " group round folder dryRun input " + metadata;
const list =
  scopes +
  " noChildren match group query doi round limit offset pendingDownloads";
const group = scopes + " ";
const definitions: Record<string, [string, string, string, string]> = {
  "guide bootstrap": [
    "读取文献台引导",
    "显示使用原则、资产位置和经验目录",
    "",
    "",
  ],
  "guide entry": [
    "阅读经验条目",
    "按稳定 ID 或短名读取单条经验",
    "",
    "gent_lit_corpus_practice",
  ],
  "guide literature_workflow": [
    "阅读文献 Playbook",
    "读取文献调研与精读端到端任务流程 Playbook",
    "",
    "",
  ],
  "guide academic_search": ["阅读调研经验", "按领域读取调研经验", "", ""],
  doctor: ["检查命令环境", "显示版本、工作区和引导可用性", "", ""],
  schema: ["查看参数结构", "查看操作的 JSON 输入结构", "", "search"],
  search: [
    "检索文献",
    "从指定来源检索论文",
    "source query limit offset dateFrom dateTo timeoutMs maxRetries mailto compact includeReferences",
    "--source openalex --query optics",
  ],
  citations: [
    "扩展引文",
    "查询参考文献、后续引用和共引",
    "input direction key title doi arxivId file limitPerSeed timeoutMs maxRetries mailto",
    "--direction references --input seeds.json",
  ],
  resolve: [
    "核对标识",
    "按论文标识或题名获取元数据证据",
    "doi pmid arxivId title firstAuthor year timeoutMs mailto includeRaw",
    "--doi 10.1038/nature14539",
  ],
  normalize: [
    "规范书目",
    "输入由 source 与 record 构成的 JSON 数组",
    "input",
    "--input items.json",
  ],
  "audit validate": [
    "检查书目",
    "核对规范记录的字段与证据",
    "input",
    "--input records.json",
  ],
  "audit dedupe": [
    "查找重复书目",
    "按标识检查重复与冲突",
    "input",
    "--input records.json",
  ],
  download: [
    "下载单份正文",
    "低层下载，显式给出目标文件",
    "url output engine maxCandidates timeoutSeconds ephemeralProfile cleanupProfile useSystemProxy expect quarantineOnMismatch",
    "--url https://arxiv.org/pdf/1706.03762 --output paper.pdf",
  ],
  verify: [
    "核验正文",
    "用独立的期望信息核对 PDF 身份",
    "file expect",
    "--file paper.pdf --expect expected.json",
  ],
  export: [
    "导出书目",
    "导出 BibTeX、RIS、NBIB 或 ENW",
    "input format output authorNamePolicy preferJournalForCcr",
    "--input records.json --format bibtex --output papers.bib",
  ],
  corpus: [
    "扫描实体目录",
    "查缺失材料和核验提示",
    scopes + " group round computeHashes",
    "--root .",
  ],
  add: [
    "收录论文",
    "下载并核验论文，支持仅收录书目",
    ingest + " metadataOnly engine useSystemProxy",
    "--root . --doi 10.1038/nature14539 --dry-run",
  ],
  import: [
    "导入本地资料",
    "导入 PDF、书目或目录。默认引用原件",
    ingest + " from mode",
    "--root . --from papers --dry-run",
  ],
  "library list": [
    "浏览论文库",
    "查看下载进度，按分组或待下载状态分页",
    list,
    "--root . --pending-downloads",
  ],
  "library find": [
    "查找论文",
    "按关键词、标识、轮次或分组筛选",
    list,
    "--root . --query optics",
  ],
  "library show": [
    "查看论文",
    "按 key 读取记录与实际位置",
    scopes + " key",
    "doi-10.1038-nature14539 --root .",
  ],
  "library prepare": [
    "准备精读",
    "将散放 PDF 整理到独立论文目录并返回位置",
    scopes + " key",
    "paper-key --root .",
  ],
  "library locate": [
    "重新定位原件",
    "按摘要重连移动后的外部文件",
    scopes + " key from",
    "doi-10.1038-nature14539 --root . --from paper.pdf",
  ],
  "library sync": ["刷新库索引", "重建 README 受管区段", scopes, "--root ."],
  "library check": [
    "核查论文库",
    "列出缺失文件和引用，可核对摘要",
    scopes + " hash",
    "--root . --hash",
  ],
  "group list": ["列出分组", "查看普通组、智能组与计数", scopes, "--root ."],
  "group suggest": [
    "推荐分组",
    "列出命中原因与高频关键词",
    group + "input",
    "--root .",
  ],
  "group create": [
    "创建分组",
    "提供名称，带 --rule 创建智能组",
    group + "parent alias rule auto",
    "图学习 --alias GNN --root .",
  ],
  "group update": [
    "编辑分组条件",
    "用 ID 或名称指定分组，更新别名、智能条件或自动归组条件",
    group + "alias rule auto noAuto",
    "图学习 --alias GNN --root .",
  ],
  "group rename": [
    "重命名分组",
    "指定原组和新名称",
    scopes,
    "图学习 图神经网络 --root .",
  ],
  "group move": [
    "移动分组",
    "指定组和父组，省略父组移至顶层",
    group + "parent",
    "图学习 --root .",
  ],
  "group delete": [
    "移除分组",
    "按 ID 或名称移除分组，保留论文",
    scopes,
    "图学习 --root .",
  ],
  "group add": [
    "加入分组",
    "将一篇或多篇加入普通组",
    group + "key",
    "图学习 --root . --key paper-key",
  ],
  "group relocate": [
    "移动论文",
    "将所选论文实际移到此分组目录",
    group + "key",
    "图学习 --root . --key paper-key",
  ],
  "group remove": [
    "移出分组",
    "从普通组移除成员，保留原件",
    group + "key",
    "图学习 --root . --key paper-key",
  ],
};
const descriptions: Record<string, string> = {
  json: "单行 JSON 输出",
  out: "排他写入完整 JSON 的路径",
  root: "课题或独立工作目录",
  library: "直接指向 literature 目录",
  input: "JSON 文件或 - 读标准输入",
  from: "来源文件或目录",
  group: "分组名称或 ID，可重复",
  key: "论文目录键",
  folder: "可选的多层目录，如 系统/内存",
  rule: "智能条件 JSON 文件",
  auto: "自动归组条件 JSON 文件",
  alias: "匹配别名，可重复",
  parent: "父组名称或 ID",
  round: "调研轮次",
  dryRun: "只预览，不下载或写入论文",
  metadataOnly: "仅保存书目",
  pendingDownloads:
    "只列出待下载论文（无本地 PDF 且未登记外部引用），含来源、目标路径与上次检查信息",
  mode: "reference 或 copy",
  match: "any 并集或 all 交集",
  noChildren: "不包含子组",
  noAuto: "移除自动归组条件",
  query: "关键词",
  limit: "返回上限",
  offset: "跳过记录数",
  source: "数据来源",
  doi: "论文 DOI",
  pmid: "PubMed ID",
  title: "论文题名",
  year: "发表年份",
  arxivId: "arXiv 标识",
  url: "论文链接",
  hash: "计算并对比 PDF 摘要",
  expect: "期望身份 JSON 文件",
  file: "PDF 路径",
  output: "输出文件路径",
  format: "导出格式",
  summary: "论文简介",
  category: "主类别",
  surveyRound: "原始轮次",
  discoveredVia: "发现方式",
  discoveredFrom: "发现来源",
  discoveredInRun: "来源 Run",
  engine: "auto、http 或 browser",
  useSystemProxy: "使用系统代理",
};
const required: Record<string, string[]> = {
  search: ["source", "query"],
  normalize: ["input"],
  audit: ["input"],
  export: ["input", "format"],
  download: ["url", "output"],
  verify: ["file", "expect"],
  "group add": ["key"],
  "group remove": ["key"],
  "group relocate": ["key"],
  "library locate": ["from"],
};
export const booleanFlags = new Set(
  "help version json dryRun metadataOnly pendingDownloads hash noChildren useSystemProxy includeRaw cleanupProfile ephemeralProfile quarantineOnMismatch computeHashes noAuto compact includeReferences preferJournalForCcr".split(
    " ",
  ),
);
export const numberFlags = new Set(
  "limit offset year round surveyRound timeoutMs timeoutSeconds maxCandidates maxRetries limitPerSeed".split(
    " ",
  ),
);
export const operation = (c: string) =>
  (({ guide: "get_guidance", verify: "verify_pdf" }) as Record<string, string>)[
    c
  ] ?? c;
export function commandName(words: string[]) {
  const [cmd, sub] = words;
  return cmd === "guide" && !sub
    ? "guide bootstrap"
    : ["guide", "group", "library", "audit"].includes(cmd ?? "")
      ? words.slice(0, 2).join(" ")
      : (cmd ?? "");
}
export function allowed(command: string) {
  if (!Object.hasOwn(definitions, command))
    throw new Error("未知命令 " + command + "，请查看 --help");
  return (definitions[command]![2] + " json out").trim().split(" ");
}
export function catalogFor(ops: ReturnType<typeof literatureOperations>) {
  const commands = Object.entries(definitions).map(
    ([command, [title, description, , example]]) => {
      const base = command.split(" ")[0]!;
      const op = ops.get(operation(base));
      const props = op ? (op.schema as z.ZodObject).shape : {};
      const flags = allowed(command).map((key) => {
        const field =
          key === "file" ? "pdfPath" : key === "output" ? "outputPath" : key;
        const type = booleanFlags.has(key)
          ? "boolean"
          : numberFlags.has(key)
            ? "number"
            : "string";
        const name = "--" + key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
        return {
          name,
          type,
          required: (required[command] ?? required[base] ?? []).includes(key),
          description: descriptions[key] ?? props[field]?.description ?? key,
        };
      });
      return {
        command,
        title,
        description,
        flags,
        examples: [
          ["dashbear-literature", command, example, "--json"]
            .filter(Boolean)
            .join(" "),
        ],
      };
    },
  );
  return { schemaVersion: 1, commands };
}
export function helpFor(
  catalog: ReturnType<typeof catalogFor>,
  words: string[],
) {
  const prefix = words.join(" ");
  const matches = catalog.commands.filter(
    (c) =>
      !prefix ||
      c.command === prefix ||
      c.command.startsWith(prefix + " ") ||
      prefix.startsWith(c.command + " "),
  );
  if (!matches.length) throw new Error("未知命令 " + prefix);
  return [
    "dashbear-literature · 文献台",
    ...matches.map(
      (c) =>
        "  " +
        c.command +
        "    " +
        c.title +
        (prefix ? " · " + c.description : ""),
    ),
    ...(matches.length === 1
      ? [
          ...matches[0]!.flags.map(
            (f) => "  " + f.name + (f.required ? " * " : "   ") + f.description,
          ),
          ...matches[0]!.examples,
        ]
      : []),
    "使用 子命令 --help 查看参数。--root 指向工作目录，--library 指向 literature。",
  ].join("\n");
}
