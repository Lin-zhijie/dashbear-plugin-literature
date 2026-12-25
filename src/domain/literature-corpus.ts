import { createHash } from "node:crypto";
import path from "node:path";

/** 课题级语料（literature/）的只读扫描契约。内容来自 record.json，事实来自磁盘。 */
export const literatureCorpusCategoryValues = [
  "foundational",
  "survey",
  "mainstream",
  "frontier",
  "baseline",
  "counter",
  "background",
] as const;

export type LiteratureCorpusCategory = (typeof literatureCorpusCategoryValues)[number];

export const literatureCorpusCategoryOrder: readonly LiteratureCorpusCategory[] = literatureCorpusCategoryValues;

export interface LiteratureCorpusKeyInfo {
  venue: string | null;
  year: number | null;
  authors: string[];
  doi: string | null;
  arxivId: string | null;
  pmid?: string | null;
  url: string | null;
  keywords: string[];
  publicationType: string | null;
  openAccessStatus: string | null;
  sourcePlatforms: string[];
  related: string[];
}

export interface LiteratureCorpusFiles {
  pdf: boolean;
  record: boolean;
  aiReport: boolean;
  humanReport: boolean;
}

export interface LiteratureCorpusFacts {
  pdfBytes: number | null;
  sha256?: string | null;
  identityStatus: string | null;
  downloadStatus: string | null;
  reviewCandidate?: string | null;
  checkedAt: string | null;
  missing: string[];
}

export interface LiteratureCorpusProvenance {
  surveyRound: number | null;
  discoveredVia: string | null;
  discoveredFrom: string | null;
  discoveredInRun: string | null;
}

/** 一次明确的阅读取舍。缺省保留原记录，不根据分类、报告或文件推测。 */
export interface LiteratureReading {
  depth: "core" | "skim" | "excluded";
  note?: string;
  decidedAt: string;
  decidedInRun?: string;
}

export interface LinkedRunRef {
  runId: string;
  note?: string;
  linkedAt?: string;
}

export interface ReadingHistoryEntry {
  depth: string;
  decidedAt: string;
  note?: string;
  decidedInRun?: string;
}

/** 单篇论文定制化工作区的标准按需子目录及其用途说明。 */
export const PAPER_WORKSPACE_SUBDIRS = [
  { name: "extracts", purpose: "可复用全文/表格/图表抽取缓存" },
  { name: "evidence", purpose: "引文核验与原文页码锚点" },
  { name: "history", purpose: "report-ai.md 重大更新前快照备份" },
  { name: "tmp", purpose: "临时解析缓存" },
] as const;

export interface LiteratureAttention {
  triage: LiteratureReading["depth"] | "untriaged";
  corePending: boolean;
  locatorMissing: boolean;
  qaPending: boolean;
  downloadGap: boolean;
}

export type MaterialState = "none" | "reference" | "managed" | "brokenReference";

/** 托管正文优先，只有登记了引用才区分可解析和断链。 */
export function materialState(pdf: boolean, reference: boolean, reachable: boolean): MaterialState {
  return pdf ? "managed" : !reference ? "none" : reachable ? "reference" : "brokenReference";
}

export interface LiteratureCorpusEntry {
  materialState?: MaterialState;
  gap?: import("./literature-gap.js").Gap | null;
  reading?: LiteratureReading;
  /** 仅在扫描结果中提供，不写回 record.json。 */
  attention?: LiteratureAttention;
  key: string;
  group: string | null;
  /** 相对课题工作区的目录，例如 literature/papers/packet-classification/arxiv-2408.04390 */
  directory: string;
  /** 散放 PDF 的原始文件名，此时 directory 是所在分组，不能写入笔记。 */
  looseFile?: string;
  /** 论文目录中唯一的非标准文件名正文。 */
  pdfFile?: string;
  groupNames?: string[];
  reference?: boolean;
  recordStamp?: string;
  materialHash?: string | null;
  name: string | null;
  category: LiteratureCorpusCategory | null;
  summary: string | null;
  provenance: LiteratureCorpusProvenance;
  keyInfo: LiteratureCorpusKeyInfo;
  files: LiteratureCorpusFiles;
  facts: LiteratureCorpusFacts;
}

export interface LiteratureCorpusIssue {
  key: string;
  kind:
    | "record_missing"
    | "record_unreadable"
    | "pdf_missing"
    | "duplicate_key"
    | "unknown_category"
    | "directory_has_no_known_file";
  detail: string;
}

export interface LiteratureCorpusScan {
  corpusRoot: string;
  exists: boolean;
  counts: {
    entries: number;
    withPdf: number;
    withAiReport: number;
    withHumanReport: number;
    withoutRecord: number;
  };
  groups: Array<{ name: string; entries: number }>;
  rounds: Array<{ round: number; entries: number }>;
  entries: LiteratureCorpusEntry[];
  issues: LiteratureCorpusIssue[];
}

export interface CorpusKeyInput {
  doi?: string | null;
  arxivId?: string | null;
  pmid?: string | null;
  title?: string | null;
}

function keyPart(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "");
}

function slugPart(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

/**
 * 由强标识派生论文 key：DOI → arXiv 基础 ID → PMID → 标题兜底。
 * 派生规则与语料扫描、迁移脚本保持一致，避免同一篇论文出现两个 key。
 */
export function deriveCorpusKey(input: CorpusKeyInput): string | null {
  const doi = (input.doi ?? "").trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, "").replace(/^doi:\s*/i, "");
  const doiKey = keyPart(doi);
  if (doiKey.length > 0) return `doi-${doiKey}`;
  const arxiv = (input.arxivId ?? "").trim().replace(/^arxiv:\s*/i, "").replace(/v\d+$/i, "");
  const arxivKey = keyPart(arxiv);
  if (arxivKey.length > 0) return `arxiv-${arxivKey}`;
  const pmid = (input.pmid ?? "").trim().replace(/[^0-9a-z]/gi, "");
  if (pmid.length > 0) return `pmid-${pmid}`;
  const title = (input.title ?? "").trim();
  if (title.length === 0) return null;
  const slug = slugPart(title) || "untitled";
  return `slug-${slug}-${createHash("sha1").update(title).digest("hex").slice(0, 8)}`;
}

/** 一篇论文一个目录：literature/papers/<group?>/<key>/paper.pdf */
export function corpusPaperPath(workspaceRoot: string, input: { key: string; group?: string }): string {
  return path.join(
    workspaceRoot,
    "literature",
    "papers",
    ...(input.group === undefined || input.group.length === 0 ? [] : [input.group]),
    input.key,
    "paper.pdf",
  );
}

export interface LiteratureCorpusResult extends LiteratureCorpusScan {
  traceId: string;
  topicId: string;
}
