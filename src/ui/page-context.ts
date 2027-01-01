import type { LiteratureBriefingEntry } from "../core/literature-briefings.js";
import type { LiteratureCorpusEntry } from "../domain/literature-corpus.js";

import { normalizeRelativePath, projectRelativePath, paperPageContextPath, type LiteraturePageContextDocTab } from "../domain/literature-links.js";
export * from "../domain/literature-links.js";

export const MAX_PAGE_CONTEXT_DETAIL_LENGTH = 1200;
export const MAX_PAGE_CONTEXT_REVISION_LENGTH = 160;
const MAX_PAGE_CONTEXT_SECTION_LENGTH = 120;

/**
 * v1 bridge `page-context` payload.
 * Describes the open material without sending document bodies. Selection text
 * stays on the separate `document-selection` event.
 */
export interface LiteraturePageContext {
  key: string;
  title: string;
  path?: string;
  revision?: string;
  selection?: string;
  dirty?: boolean;
  location?: string;
  detail?: string;
}

export type LiteraturePageContextView = "catalog" | "browse" | "briefings";

export interface LiteraturePaperPageView {
  docTab?: LiteraturePageContextDocTab;
  /** True when the paper PDF is shown side by side with the active material. */
  comparingPdf?: boolean;
  /** 1-based page reported by the open PDF reader; ignored unless positive. */
  pdfPage?: number | null;
  /** Real heading currently in view; dropped whenever unsaved drafts exist. */
  section?: string | null;
}

export interface LiteratureBriefingPageView {
  section?: string | null;
}

export interface LiteraturePageContextSelectorInput {
  view: LiteraturePageContextView;
  entry: LiteratureCorpusEntry | null;
  briefing: LiteratureBriefingEntry | null;
  drafts?: Readonly<Record<string, string>>;
  paperView?: LiteraturePaperPageView;
  briefingView?: LiteratureBriefingPageView;
}

function cleanInline(value: string | null | undefined): string | undefined {
  const clean = value?.replace(/\s+/g, " ").trim();
  return clean ? clean : undefined;
}

function limitText(value: string | null | undefined, maxLength: number): string | undefined {
  const clean = cleanInline(value);
  if (!clean) return undefined;
  if (clean.length <= maxLength) return clean;
  let cut = clean.slice(0, maxLength - 1);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return cut.trimEnd() + "…";
}

function limitDetail(value: string | null | undefined): string | undefined {
  return limitText(value, MAX_PAGE_CONTEXT_DETAIL_LENGTH);
}

function limitRevision(value: string | null | undefined): string | undefined {
  return limitText(value, MAX_PAGE_CONTEXT_REVISION_LENGTH);
}

function hasDraft(drafts: Readonly<Record<string, string>> | undefined, paths: readonly string[]): boolean {
  if (!drafts) return false;
  const draftPaths = new Set(Object.keys(drafts).map(normalizeRelativePath));
  return paths.some(path => draftPaths.has(normalizeRelativePath(path)));
}

function paperDraftPaths(entry: LiteratureCorpusEntry): string[] {
  if (entry.looseFile) return [];
  const directory = normalizeRelativePath(entry.directory);
  if (!directory) return [];
  return [`${directory}/report-ai.md`, `${directory}/report-human.md`];
}

function paperRevision(entry: LiteratureCorpusEntry): string | undefined {
  return limitRevision(entry.materialHash)
    ?? limitRevision(entry.facts.sha256)
    ?? limitRevision(entry.facts.checkedAt);
}

function paperBibliographicDetail(entry: LiteratureCorpusEntry): string | undefined {
  const parts: string[] = [];
  const authors = entry.keyInfo.authors
    .map(author => cleanInline(author))
    .filter((author): author is string => Boolean(author));
  if (authors.length > 0) {
    parts.push(authors.length > 5 ? `${authors.slice(0, 5).join(", ")} 等` : authors.join(", "));
  }
  const venue = cleanInline(entry.keyInfo.venue);
  const year = entry.keyInfo.year === null ? undefined : String(entry.keyInfo.year);
  const venueYear = [venue, year].filter(Boolean).join(" ");
  if (venueYear) parts.push(venueYear);
  const publicationType = cleanInline(entry.keyInfo.publicationType);
  if (publicationType) parts.push(publicationType);
  const doi = cleanInline(entry.keyInfo.doi);
  if (doi) parts.push(`DOI: ${doi}`);
  const arxivId = cleanInline(entry.keyInfo.arxivId);
  if (arxivId) parts.push(`arXiv: ${arxivId}`);
  const pmid = cleanInline(entry.keyInfo.pmid);
  if (pmid) parts.push(`PMID: ${pmid}`);
  return parts.length ? parts.join(" · ") : undefined;
}

const PAPER_DOC_TAB_LABELS: Record<LiteraturePageContextDocTab, string> = {
  pdf: "PDF 正文",
  ai: "AI 精读",
  human: "人类笔记",
  record: "规范记录",
};

function positivePageNumber(value: number | null | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1) return undefined;
  return Math.floor(value);
}

function paperTabViewText(entry: LiteratureCorpusEntry, tab: LiteraturePageContextDocTab): string {
  const label = `当前查看：${PAPER_DOC_TAB_LABELS[tab]}`;
  if (tab === "pdf") {
    if (entry.files.pdf) return label;
    if (entry.reference) return `${label}（外部引用）`;
    return `${label}（尚无本地 PDF）`;
  }
  if (entry.looseFile) return `${label}（散放 PDF 尚未整理为独立目录）`;
  if (tab === "ai" && !entry.files.aiReport) return `${label}（尚未生成）`;
  if (tab === "human" && !entry.files.humanReport) return `${label}（尚未记录）`;
  if (tab === "record" && !entry.files.record) return `${label}（尚未建档）`;
  return label;
}

function buildPaperViewDetail(
  entry: LiteratureCorpusEntry,
  view: LiteraturePaperPageView | undefined,
  dirty: boolean,
): string | undefined {
  const parts: string[] = [];
  const tab = view?.docTab;
  if (tab) {
    parts.push(paperTabViewText(entry, tab));
    const page = positivePageNumber(view?.pdfPage);
    if (tab === "pdf") {
      if (page) parts.push(`当前第 ${page} 页`);
    } else if (view?.comparingPdf) {
      parts.push(page ? `正在对照 PDF 正文第 ${page} 页` : "正在对照 PDF 正文");
    }
    if ((tab === "ai" || tab === "human") && !dirty) {
      const section = limitText(view?.section, MAX_PAGE_CONTEXT_SECTION_LENGTH);
      if (section) parts.push(`当前小节：${section}`);
    }
  } else {
    const page = positivePageNumber(view?.pdfPage);
    if (page) parts.push(`PDF 第 ${page} 页`);
    if (!dirty) {
      const section = limitText(view?.section, MAX_PAGE_CONTEXT_SECTION_LENGTH);
      if (section) parts.push(`当前小节：${section}`);
    }
  }
  if (dirty) parts.push("含未保存草稿（正文未附）");
  return parts.length ? parts.join(" · ") : undefined;
}

export function buildPaperPageContext(
  entry: LiteratureCorpusEntry | null,
  drafts?: Readonly<Record<string, string>>,
  view?: LiteraturePaperPageView,
): LiteraturePageContext | null {
  if (!entry) return null;
  const path = paperPageContextPath(entry, view?.docTab);
  const revision = paperRevision(entry);
  const dirty = hasDraft(drafts, paperDraftPaths(entry));
  const detail = limitDetail([
    buildPaperViewDetail(entry, view, dirty),
    paperBibliographicDetail(entry),
  ].filter(Boolean).join(" · "));
  return {
    key: `literature:paper:${entry.key}`,
    title: cleanInline(entry.name) ?? entry.key,
    ...(path ? { path } : {}),
    ...(revision ? { revision } : {}),
    ...(dirty ? { dirty: true } : {}),
    ...(detail ? { detail } : {}),
  };
}

function buildBriefingViewDetail(view: LiteratureBriefingPageView | undefined, dirty: boolean): string {
  const parts = ["当前查看：领域简报"];
  if (!dirty) {
    const section = limitText(view?.section, MAX_PAGE_CONTEXT_SECTION_LENGTH);
    if (section) parts.push(`当前小节：${section}`);
  }
  if (dirty) parts.push("含未保存草稿（正文未附）");
  return parts.join(" · ");
}

export function buildBriefingPageContext(
  briefing: LiteratureBriefingEntry | null,
  drafts?: Readonly<Record<string, string>>,
  view?: LiteratureBriefingPageView,
): LiteraturePageContext | null {
  if (!briefing) return null;
  const path = projectRelativePath(normalizeRelativePath(briefing.relativePath));
  const revision = limitRevision(briefing.updatedAt);
  const dirty = hasDraft(drafts, [briefing.relativePath]);
  const detail = limitDetail(buildBriefingViewDetail(view, dirty));
  return {
    key: `literature:briefing:${briefing.slug}`,
    title: cleanInline(briefing.title) ?? briefing.slug,
    ...(path ? { path } : {}),
    ...(revision ? { revision } : {}),
    ...(dirty ? { dirty: true } : {}),
    ...(detail ? { detail } : {}),
  };
}

export function selectLiteraturePageContext(input: LiteraturePageContextSelectorInput): LiteraturePageContext | null {
  if (input.view === "browse") return buildPaperPageContext(input.entry, input.drafts, input.paperView);
  if (input.view === "briefings") return buildBriefingPageContext(input.briefing, input.drafts, input.briefingView);
  return null;
}

/** Only identifiers and reader coordinates cross the automatic location bridge. */
export function readingLocation(
  material: LiteraturePageContext | null,
  view: LiteraturePageContextView,
  { docTab, comparingPdf, pdfPage, section }: LiteraturePaperPageView,
  overlay: "groups" | "add" | "readme" | "create" | "loading" | null,
  page: number,
  pending: boolean,
): LiteraturePageContext {
  if (overlay) return {
    key: `literature:view:${overlay}`,
    title: { groups: "管理分组", add: "收录论文", readme: "语料总览", create: "新建报告", loading: "定位中" }[overlay],
  };
  if (!material) return {
    key: `literature:view:${view}`,
    title: { catalog: pending ? "待下载论文" : "整体列表", browse: "分门别类", briefings: "报告列表" }[view],
    ...(view === "catalog" && page > 0 ? { location: `第 ${page} 页` } : {}),
  };
  const { key, title, path, dirty } = material;
  const briefing = view === "briefings";
  const parts = [briefing ? "领域简报" : docTab ? PAPER_DOC_TAB_LABELS[docTab] : "论文"];
  if (!dirty && section && /^[1-9]\d{0,6}$/.test(section)) parts.push(`第 ${section} 节`);
  if (!briefing && (docTab === "pdf" || comparingPdf)) {
    const n = positivePageNumber(pdfPage);
    if (comparingPdf) parts.push("对照 PDF");
    if (n) parts.push(`第 ${n} 页`);
  }
  return {
    key,
    title: /(?:\w+:\/\/|www\.|[\x00-\x1f\x7f]|[\\]|[\w.+-]+@)/i.test(title) ? parts[0]! : title.slice(0, 160),
    ...(path ? { path } : {}),
    ...(dirty ? { dirty } : {}),
    location: parts.join(" · ").slice(0, 80),
  };
}

export function pageContextSignature(context: LiteraturePageContext | null): string {
  if (!context) return "null";
  return JSON.stringify([
    context.key,
    context.title,
    context.location ?? null,
    context.path ?? null,
    context.revision ?? null,
    context.selection ?? null,
    context.dirty === true,
    context.detail ?? null,
  ]);
}

export function literatureObjectLink(context: LiteraturePageContext, page?: number | null): string {
  const briefing = context.key.startsWith("literature:briefing:");
  const kind = briefing ? "briefing" : /\/report-(?:ai|human)\.md$/i.test(context.path ?? "") ? "material" : "paper";
  const key = context.key.replace(/^literature:(?:paper|briefing):/, "");
  const params = new URLSearchParams();
  if (context.path && /\.(?:md|json|pdf)$/i.test(context.path)) params.set("path", context.path);
  if (kind === "paper" && context.path?.toLowerCase().endsWith(".pdf") && page && Number.isSafeInteger(page) && page > 0) params.set("page", String(page));
  return `dashbear://plugin/literature/${kind}/${encodeURIComponent(key)}${params.size ? "?" + params : ""}`;
}
