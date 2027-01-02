import { cliPrefix } from "./prefix.js";
import { z } from "zod";
import type { literatureOperations } from "../mcp/literature-tools.js";

import { options } from "../library/ingest.js";
import { groupEdit } from "../library/groups.js";
import { itemSchema } from "../library/import.js";
import { annotation, decision } from "../library/catalog.js";
import { triageValues } from "../core/attention.js";

// 文件允许逐项覆盖默认值。合并后的每行必须通过库层的 decision 校验。
export const triageFile = z.array(z.union([
  decision.shape.key, decision.partial({ depth: true }),
])).min(1);
const triageFlags: Record<string, string> = {
  key: "已建档的论文目录键，可重复传不同 --key，也可给一个位置 KEY；与 --from 互斥",
  depth: "直接指定键或任一文件项缺 depth 时必填。core 核心精读、skim 背景速览、excluded 偏题排除",
  from: "非空 JSON 数组文件或 - 读标准输入；元素为目录键或 {key, depth?, note?, run?}，逐项字段优先",
  note: "可选定位或理由，skim 和 excluded 应在此或 summary 留一句话",
  run: "可选 Run ID，写入 decidedInRun",
};
export function triageContract(expert = false) {
  const scoped = decision.omit({ run: true });
  return {
    input: z.toJSONSchema(z.array(expert ? scoped : decision).min(1), { io: "input" }),
    from: z.toJSONSchema(expert ? z.array(z.union([decision.shape.key, scoped.partial({ depth: true })])).min(1) : triageFile, { io: "input" }),
    rules: {
      direct: { required: ["key", "depth"], positional: "key", excludes: ["from"] },
      file: { required: ["from"], excludes: ["key"], defaults: expert ? ["depth", "note"] : ["depth", "note", "run"] },
      uniqueBy: "key", mutuallyExclusive: [["root", "library"]],
      effect: expert ? "每项需要 key、depth。重新分诊后替换 reading。" : "每项合并后必有 key、depth。重分诊整体替换 reading，自动记录 decidedAt，未提供的旧 note 和 Run 不保留。",
    },
  };
}

const scopes = "root library";
const metadata =
  "doi title year pmid arxivId url summary category surveyRound discoveredVia discoveredFrom discoveredInRun";
const ingest = scopes + " group round folder createGroup dryRun input " + metadata;
const list =
  scopes +
  " noChildren match group query doi round limit offset pendingDownloads triage corePending qaPending locatorMissing";
const group = scopes + " ";
const definitions: Record<string, [string, string, string, string]> = {
  "guide bootstrap": [
    "读取文献插件引导",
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
  doctor: ["检查命令环境", "核查引导与本机命令，比较配套及 PATH 程序的路径、摘要、版本和实际命令", "", ""],
  schema: ["查看参数结构", "查看操作的 JSON 输入结构，分诊用 schema library triage", "", "search"],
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
    "查看下载进度，按分组、分诊或材料缺口分页",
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
  "library attach": [
    "绑定已核验正文", "按已有书目验证本地 PDF，并排他写入托管正文",
    scopes + " key from", "paper-key --root . --from paper.pdf",
  ],
  "library annotate": [
    "标注文献", "只修改简介、类别或关键词",
    scopes + " key summary category keywords", "paper-key --root . --keywords 系统,网络",
  ],
  "library triage": [
    "记录阅读分诊",
    "至少一个已建档目录键，每项必须有 depth。直接指定 KEY 或 --key 配 --depth，或用 --from，批内禁止重复键。重分诊替换整个 reading（含旧 note 和 Run），分组不改变分诊。",
    scopes + " key depth note run from",
    "paper-key --root . --depth skim --note 背景综述",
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
    "按 key、文件、未归组、轮次或关键词批量加入普通组",
    group + "key from ungrouped round query",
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
  folder: "--group 的目录路径别名，优先作为首组",
  createGroup: "显式允许创建缺少的普通组及父目录",
  ungrouped: "仅选尚未归入普通组的论文",
  keywords: "逗号分隔的关键词，可重复传入",
  rule: "智能条件 JSON 文件",
  auto: "自动归组条件 JSON 文件",
  alias: "匹配别名，可重复",
  parent: "父组名称或 ID",
  round: "调研轮次",
  dryRun: "只预览，不下载或写入论文",
  metadataOnly: "仅保存书目",
  depth: "本次决定 core、skim 或 excluded",
  note: "一句话说明定位或理由",
  run: "作出决定的 Run ID",
  triage: "untriaged、core、skim 或 excluded",
  corePending: "仅核心且缺 AI 精读报告",
  qaPending: "仅正文身份待复核",
  locatorMissing: "仅速览或排除且缺一句话定位",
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
  "library attach": ["from"],
  "group remove": ["key"],
  "group relocate": ["key"],
  "library locate": ["from"],
};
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
type Operations = ReturnType<typeof literatureOperations>;
const textArg = z.string().min(1);
const globalArgs = { json: z.boolean(), out: textArg, help: z.boolean(), version: z.boolean() };

// CLI 路径参数在读取 JSON 前先验路径。其余字段优先取实际操作的输入约束。
export function flagSchema(ops: Operations, command: string) {
  const base = command.split(" ")[0]!;
  const op = ops.get(operation(base));
  const props = op ? (op.schema as z.ZodObject).shape : {};
  const local: z.ZodRawShape = {
    ...globalArgs, root: textArg, library: textArg, input: textArg, from: textArg,
    expect: textArg, rule: textArg, auto: textArg, noAuto: z.boolean(),
    noChildren: z.boolean(), match: z.enum(["any", "all"]), hash: z.boolean(),
    pendingDownloads: z.boolean(), corePending: z.boolean(), qaPending: z.boolean(),
    locatorMissing: z.boolean(), triage: z.enum(triageValues),
    limit: z.number().int().nonnegative(), offset: z.number().int().nonnegative(),
    query: textArg, group: options.shape.groups, key: z.array(textArg),
    ...itemSchema.shape, ...options.shape,
    year: itemSchema.shape.year.unwrap().unwrap(),
    surveyRound: itemSchema.shape.surveyRound.unwrap().unwrap(),
    ...(base === "group" && { ...groupEdit.shape, alias: groupEdit.shape.aliases, auto: textArg }),
    ...(command === "library annotate" && annotation.shape),
    ...(command === "library triage" && { ...decision.shape, key: z.array(decision.shape.key) }),
  };
  const shape: Record<string, z.ZodType> = {};
  for (const key of allowed(command)) {
    const field = key === "file" ? "pdfPath" : key === "output" ? "outputPath" : key;
    const schema = key === "expect" ? textArg : props[field] ?? local[key];
    if (!schema) throw new Error(command + " 缺少选项定义 " + key);
    shape[key] = schema as z.ZodType;
  }
  return z.object(shape);
}
function properties(schema: z.ZodObject) {
  return z.toJSONSchema(schema, { io: "input" }).properties as Record<string, z.core.JSONSchema.BaseSchema>;
}
const flagType = (type: unknown) => type === "number" || type === "integer" ? "number"
  : type === "boolean" ? "boolean" : type === "array" ? "repeatable" : "string";
const flagName = (key: string) => "--" + key.replace(/[A-Z]/g, c => "-" + c.toLowerCase());

// 启动指导和根帮助共用同一份可见命令目录。列名称无需构建操作或生成参数 schema。
export function commandNames(expert = false) {
  return Object.keys(definitions).filter(name => !expert || !["doctor", "library locate"].includes(name));
}

export function catalogFor(ops: ReturnType<typeof literatureOperations>, expert = false, direct = false) {
  const commands = commandNames(expert).map(
    command => {
      const [title, description, , example] = definitions[command]!;
      const base = command.split(" ")[0]!;
      const usage = direct ? example.replace("--root .", "").trim()
        : expert ? example.replace("--root .", "--root work")
          .replace(/(--(?:from|input|file|expect)) (\S+)/g, "$1 input/$2")
          .replace("--output ", "--output output/")
        : example;
      const schema = flagSchema(ops, command);
      const props = properties(schema);
      const flags = allowed(command).filter(key => !expert || direct || !["run", "discoveredInRun"].includes(key)).map((key) => {
        const type = flagType(props[key]?.type);
        const name = flagName(key);
        return {
          name,
          type,
          required: (required[command] ?? required[base] ?? []).includes(key),
          ...(command === "library triage" && ["key", "depth", "from"].includes(key)
            ? { requiredWhen: key === "key" ? "无 --from 且无位置 KEY" : key === "from" ? "无直接目录键" : "任一项未提供 depth" } : {}),
          description: expert && key === "root" ? (direct ? "本课题根目录，可省略" : "固定为 work/，可省略")
            : expert && key === "mode" ? "仅支持 copy"
            : expert && key === "library" ? (direct ? "本课题的 literature/，可省略" : "固定为 work/literature/，可省略")
            : expert && !direct && command === "library triage" && key === "from" ? "输入目录键或带 key、depth、note 的数组"
            : (command === "library triage" ? triageFlags[key] : undefined)
            ?? descriptions[key] ?? schema.shape[key]?.description ?? key,
        };
      });
      return {
        command,
        title,
        description: expert && command === "import" ? "将材料复制到文献库" : expert && !direct && command === "library triage" ? "按论文键和阅读深度分诊，重新分诊会替换原决定。" : description,
        flags,
        ...(command === "library triage" && { contract: triageContract(expert && !direct) }),
        examples: [
          [cliPrefix, command, usage, "--json"]
            .filter(Boolean)
            .join(" "),
          ...(!expert && command === "library triage" ? [
            cliPrefix + " library triage --key A --key B --root . --depth core --run run-1 --json",
            cliPrefix + " library triage --library ./literature --from decisions.json --json",
          ] : []),
        ],
      };
    },
  );
  return { schemaVersion: 1, commands };
}
/** 第一遍保留位置和等号右侧原文；第二遍按命令判定是否取下一个词。 */
export function parseArgs(argv: string[], ops: Operations, catalog = catalogFor(ops)) {
  const tokens = argv.map(arg => {
    const match = /^--([^=]+)(?:=([\s\S]*))?$/.exec(arg);
    return { arg, name: match?.[1], inline: match?.[2] };
  });
  // 前置选项可能在命令之前。只跨过有独立取值的选项，保留其原始位置供第二遍验证。
  const head: string[] = [];
  for (let i = 0; i < tokens.length && head.length < 2; i++) {
    const { name, inline, arg } = tokens[i]!;
    if (!name) { head.push(arg); continue; }
    if (inline !== undefined || name.startsWith("no-")) continue;
    const takesValue = catalog.commands.some(c => c.flags.some(f => f.name === arg && f.type !== "boolean"));
    if (takesValue && !tokens[i + 1]?.name) i++;
  }
  const command = commandName(head);
  const fields: Record<string, z.ZodType> = { ...globalArgs };
  if (Object.hasOwn(definitions, command)) Object.assign(fields, flagSchema(ops, command).shape);
  const props = properties(z.object(fields));
  const words: string[] = [], flags: Record<string, string | number | boolean | string[]> = Object.create(null);
  const camel = (s: string) => s.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
  for (let i = 0; i < tokens.length; i++) {
    const { name, inline, arg } = tokens[i]!;
    if (!name) { words.push(arg); continue; }
    // noChildren、noAuto 是独立参数，优先于通用布尔取反。
    const negate = name.startsWith("no-") && !Object.hasOwn(fields, camel(name));
    const key = camel(negate ? name.slice(3) : name);
    if (!Object.hasOwn(fields, key)) throw new Error("此操作不支持 --" + name);
    const spec = props[key]!, type = flagType(spec.type);
    if (negate && (type !== "boolean" || inline !== undefined)) throw new Error("无效布尔选项 --" + name);
    if (key in flags && type !== "repeatable") throw new Error("重复参数 --" + name);
    let value: unknown;
    if (type === "boolean") {
      value = inline === undefined ? !negate : inline === "true" ? true : inline === "false" ? false : inline;
    } else {
      const raw = inline ?? (tokens[i + 1]?.name ? undefined : tokens[++i]?.arg);
      if (!raw?.trim()) throw new Error("缺少参数 --" + name);
      value = type === "number" ? Number(raw)
        : type === "repeatable" ? [...((flags[key] as string[]) ?? []), raw] : raw;
    }
    const parsed = fields[key]!.safeParse(value);
    if (!parsed.success) {
      const range = type === "number" ? " 范围 " + (spec.minimum ?? "-∞") + " 至 " + (spec.maximum ?? "+∞") : "";
      throw new Error("--" + name + range + " " + parsed.error.issues[0]!.message);
    }
    flags[key] = parsed.data as typeof flags[string];
  }
  return { words, flags };
}

/** 只识别命令调用，忽略说明文字、全局开关和命令后的普通参数。 */
export function checkGuidance(catalog: ReturnType<typeof catalogFor>, texts: string[]) {
  const known = new Set(catalog.commands.map(c => c.command));
  const mentioned = new Set<string>();
  for (const text of texts) {
    for (const m of text.matchAll(/\b(?:dashbear-literature|dashbear plugin literature)[ \t]+([a-z][\w-]*)(?:[ \t]+([a-z][\w-]*))?/g)) {
      mentioned.add(commandName(m[2] ? [m[1]!, m[2]] : [m[1]!]));
    }
  }
  const missing = [...mentioned].filter(c => !known.has(c));
  return { checked: mentioned.size, missing, ...(missing.length && {
    message: "当前 CLI 二进制落后于引导文档，需重建/更新 CLI",
  }) };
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
    cliPrefix + " · 文献",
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
          ...(matches[0]!.contract ? [`结构见 ${cliPrefix} schema library triage。--root 与 --library 不能同时使用。`] : []),
        ]
      : []),
    "使用 子命令 --help 查看参数。--root 指向工作目录，--library 指向 literature。",
  ].join("\n");
}
