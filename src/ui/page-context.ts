import type { LiteratureBriefingEntry } from "../core/literature-briefings.js";
import type { LiteratureCorpusEntry } from "../domain/literature-corpus.js";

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

export type LiteraturePageContextDocTab = "pdf" | "ai" | "human" | "record";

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

function normalizeRelativePath(value: string): string {
  return value
    .replaceAll("\\", "/")
    .replace(/^\.\/+/, "")
    .replace(/\/+/g, "/")
    .replace(/\/$/, "");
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

function projectRelativePath(value: string | null | undefined): string | undefined {
  return normalizeLiteratureObjectPath(value ?? "") ?? undefined;
}

export function paperPageContextPath(
  entry: Pick<LiteratureCorpusEntry, "directory" | "looseFile"> & Partial<Pick<LiteratureCorpusEntry, "pdfFile" | "files">>,
  docTab?: LiteraturePageContextDocTab,
): string | undefined {
  const directory = normalizeRelativePath(entry.directory);
  if (!directory) return undefined;
  if (entry.looseFile) {
    const looseFile = normalizeRelativePath(entry.looseFile);
    if (!looseFile) return undefined;
    return projectRelativePath(`${directory}/${looseFile}`);
  }
  if (docTab === "pdf" && entry.files?.pdf) {
    const pdfFile = entry.pdfFile ? normalizeRelativePath(entry.pdfFile) : "paper.pdf";
    return projectRelativePath(`${directory}/${pdfFile}`);
  }
  if (docTab === "ai" && entry.files?.aiReport) return projectRelativePath(`${directory}/report-ai.md`);
  if (docTab === "human" && entry.files?.humanReport) return projectRelativePath(`${directory}/report-human.md`);
  if (docTab === "record" && entry.files?.record) return projectRelativePath(`${directory}/record.json`);
  return projectRelativePath(directory);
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
  const kind = context.key.startsWith("literature:briefing:") ? "briefing" : "paper";
  const params = new URLSearchParams();
  if (context.path && /\.(?:md|json|pdf)$/i.test(context.path)) params.set("path", context.path);
  if (kind === "paper" && page && Number.isSafeInteger(page) && page > 0) params.set("page", String(page));
  return `dashbear://plugin/literature/${kind}/${encodeURIComponent(context.key)}${params.size ? "?" + params : ""}`;
}

export type LiteratureOpenResult = { requestId: string } & ({ ok: true; key: string } | { ok: false; error: string });

export interface LiteratureOpenObjectPayload {
  requestId?: string;
  kind?: string;
  page?: number;
  path?: string;
  key?: string;
}

export interface LiteratureOpenObjectRequest extends LiteratureOpenObjectPayload {
  seq: number;
}

export type LiteratureOpenDocTab = LiteraturePageContextDocTab;

export type LiteratureOpenObjectTarget =
  | { kind: "paper"; paperKey: string; docTab: LiteratureOpenDocTab }
  | { kind: "briefing"; slug: string };

export type LiteratureOpenObjectRequestKind = "paper" | "briefing" | "unknown-key" | "invalid" | "empty";

export interface LiteratureOpenObjectClassification {
  kind: LiteratureOpenObjectRequestKind;
  path?: string;
  key?: string;
}

/** 只接受课题根下、带 workspaceDir 前缀且不含穿越段的相对路径。 */
export function normalizeLiteratureObjectPath(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  const slash = trimmed.replaceAll("\\", "/");
  if (slash.startsWith("/") || /^[a-zA-Z]:/.test(slash) || slash.includes("://")) return null;
  const segments = slash.split("/").filter(segment => segment.length > 0);
  while (segments[0] === ".") segments.shift();
  if (segments.length < 2 || segments.some(segment => segment === "." || segment === "..")) return null;
  if (segments[0] !== "literature") return null;
  return segments.join("/");
}

export function literatureOpenObjectPathKind(path: string): "paper" | "briefing" | null {
  if (path.startsWith("literature/papers/")) return "paper";
  if (path.startsWith("literature/briefings/")) return "briefing";
  return null;
}

export function classifyLiteratureOpenObjectRequest(
  request: LiteratureOpenObjectPayload,
): LiteratureOpenObjectClassification {
  if ((request.path !== undefined && typeof request.path !== "string")
    || (request.key !== undefined && typeof request.key !== "string")
    || (request.kind !== undefined && !["paper", "briefing", "material"].includes(request.kind))
    || (request.page !== undefined && (!Number.isSafeInteger(request.page) || request.page < 1))) return { kind: "invalid" };
  const rawPath = request.path?.trim();
  if (request.path !== undefined && !rawPath) return { kind: "invalid" };
  if (rawPath) {
    const path = normalizeLiteratureObjectPath(rawPath);
    if (!path) return { kind: "invalid" };
    const kind = literatureOpenObjectPathKind(path);
    return kind ? { kind, path } : { kind: "invalid", path };
  }
  const key = request.key?.trim();
  if (!key) return { kind: "empty" };
  if (request.kind === "paper" || request.kind === "briefing") return { kind: request.kind, key };
  if (key.startsWith("literature:paper:")) return { kind: "paper", key };
  if (key.startsWith("literature:briefing:")) return { kind: "briefing", key };
  return { kind: "unknown-key", key };
}

export function preferredPaperDocTab(entry: LiteratureCorpusEntry): LiteratureOpenDocTab {
  if (entry.files.pdf || entry.reference) return "pdf";
  if (entry.files.aiReport) return "ai";
  if (entry.files.humanReport) return "human";
  if (entry.files.record) return "record";
  return "pdf";
}

function paperExactPaths(entry: LiteratureCorpusEntry): string[] {
  const directory = normalizeRelativePath(entry.directory);
  if (!directory) return [];
  if (entry.looseFile) {
    const looseFile = normalizeRelativePath(entry.looseFile);
    return looseFile ? [`${directory}/${looseFile}`] : [];
  }
  const paths = new Set<string>([directory]);
  const pdfFile = entry.pdfFile ? normalizeRelativePath(entry.pdfFile) : "";
  paths.add(`${directory}/${pdfFile || "paper.pdf"}`);
  paths.add(`${directory}/record.json`);
  paths.add(`${directory}/report-ai.md`);
  paths.add(`${directory}/report-human.md`);
  return [...paths];
}

function paperMaterialDocTabForPath(entry: LiteratureCorpusEntry, path: string): LiteratureOpenDocTab | undefined {
  const directory = normalizeRelativePath(entry.directory);
  if (!directory || path === directory) return undefined;
  const relative = path.startsWith(`${directory}/`) ? path.slice(directory.length + 1) : "";
  if (!relative || relative.includes("/")) return undefined;
  const file = relative.toLowerCase();
  const looseFile = entry.looseFile ? normalizeRelativePath(entry.looseFile).toLowerCase() : null;
  const pdfFile = entry.pdfFile ? normalizeRelativePath(entry.pdfFile).toLowerCase() : "paper.pdf";
  if (file === looseFile || file === pdfFile || file.endsWith(".pdf")) {
    return entry.files.pdf || entry.reference ? "pdf" : undefined;
  }
  if (file === "report-ai.md") return entry.files.aiReport ? "ai" : undefined;
  if (file === "report-human.md") return entry.files.humanReport ? "human" : undefined;
  if (file === "record.json") return entry.files.record ? "record" : undefined;
  return undefined;
}

export function targetContextKey(target: LiteratureOpenObjectTarget): string {
  return target.kind === "paper" ? `literature:paper:${target.paperKey}` : `literature:briefing:${target.slug}`;
}

export function resolveLiteratureOpenObject(
  request: LiteratureOpenObjectPayload,
  entries: readonly LiteratureCorpusEntry[],
  briefings: readonly LiteratureBriefingEntry[] | null,
): LiteratureOpenObjectTarget | null {
  const classification = classifyLiteratureOpenObjectRequest(request);
  if (classification.kind === "invalid" || classification.kind === "empty") return null;
  const { key, kind, page } = request;
  const query = key && (kind === "paper" || kind === "briefing") && !key.startsWith("literature:")
    ? { ...request, key: `literature:${kind}:${key}` } : request;
  const target = lookupLiteratureObject(query, entries, briefings);
  // Legacy path-only messages used to allow arbitrary files under a paper's directory.
  if (!target || (!request.requestId && !kind && page === undefined)) return target;
  if (kind && kind !== "material" && kind !== target.kind) return null;
  const id = target.kind === "paper" ? target.paperKey : target.slug;
  if (key !== undefined && key !== id && key !== targetContextKey(target)) return null;
  if (target.kind === "briefing") {
    return page === undefined && briefings?.filter(item => item.slug === id).length === 1 ? target : null;
  }
  const matches = entries.filter(entry => entry.key === id);
  const entry = matches[0];
  if (!entry || matches.length !== 1) return null;
  if (page !== undefined && (target.docTab !== "pdf" || !entry.files.pdf)) return null;
  const path = classification.path;
  if (path && path !== normalizeRelativePath(entry.directory) && path !== paperPageContextPath(entry, target.docTab)) return null;
  return target;
}

function lookupLiteratureObject(
  request: LiteratureOpenObjectPayload,
  entries: readonly LiteratureCorpusEntry[],
  briefings: readonly LiteratureBriefingEntry[] | null,
): LiteratureOpenObjectTarget | null {
  const rawPath = request.path?.trim();
  if (rawPath) {
    const path = normalizeLiteratureObjectPath(rawPath);
    if (!path) return null;
    const exact: LiteratureOpenObjectTarget[] = [];
    const descendants: LiteratureOpenObjectTarget[] = [];
    for (const entry of entries) {
      if (paperExactPaths(entry).includes(path)) {
        exact.push({
          kind: "paper",
          paperKey: entry.key,
          docTab: paperMaterialDocTabForPath(entry, path) ?? preferredPaperDocTab(entry),
        });
        continue;
      }
      if (!entry.looseFile) {
        const directory = normalizeRelativePath(entry.directory);
        if (directory && path.startsWith(`${directory}/`)) {
          descendants.push({
            kind: "paper",
            paperKey: entry.key,
            docTab: paperMaterialDocTabForPath(entry, path) ?? preferredPaperDocTab(entry),
          });
        }
      }
    }
    if (briefings) {
      for (const briefing of briefings) {
        if (normalizeRelativePath(briefing.relativePath) === path) {
          exact.push({ kind: "briefing", slug: briefing.slug });
        }
      }
    }
    if (exact.length === 1) return exact[0] ?? null;
    if (exact.length > 1) return null;
    return descendants.length === 1 ? descendants[0] ?? null : null;
  }

  const rawKey = request.key?.trim();
  if (!rawKey) return null;
  if (rawKey.startsWith("literature:paper:")) {
    const paperKey = rawKey.slice("literature:paper:".length);
    const matches = entries.filter(entry => entry.key === paperKey);
    if (matches.length !== 1) return null;
    const entry = matches[0];
    return entry ? { kind: "paper", paperKey: entry.key, docTab: preferredPaperDocTab(entry) } : null;
  }
  if (rawKey.startsWith("literature:briefing:")) {
    const slug = rawKey.slice("literature:briefing:".length);
    const matches = (briefings ?? []).filter(briefing => briefing.slug === slug);
    if (matches.length !== 1) return null;
    const briefing = matches[0];
    return briefing ? { kind: "briefing", slug: briefing.slug } : null;
  }
  // 未带命名空间的 key 需要同时核对书目和简报，无法确认完整列表时按不唯一处理。
  if (briefings === null) return null;
  const paperMatches = entries.filter(entry => entry.key === rawKey);
  const briefingMatches = (briefings ?? []).filter(briefing => briefing.slug === rawKey);
  if (paperMatches.length + briefingMatches.length !== 1) return null;
  if (paperMatches.length === 1) {
    const entry = paperMatches[0];
    return entry ? { kind: "paper", paperKey: entry.key, docTab: preferredPaperDocTab(entry) } : null;
  }
  const briefing = briefingMatches[0];
  return briefing ? { kind: "briefing", slug: briefing.slug } : null;
}
