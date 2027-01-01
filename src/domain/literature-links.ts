import type { LiteratureBriefingEntry } from "../core/literature-briefings.js";
import type { LiteratureCorpusEntry, LiteratureCorpusIssue } from "./literature-corpus.js";

export type LiteraturePageContextDocTab = "pdf" | "ai" | "human" | "record";

export function normalizeRelativePath(value: string): string {
  return value
    .replaceAll("\\", "/")
    .replace(/^\.\/+/, "")
    .replace(/\/+/g, "/")
    .replace(/\/$/, "");
}

export function projectRelativePath(value: string | null | undefined): string | undefined {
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
  briefings: readonly Pick<LiteratureBriefingEntry, "slug" | "relativePath">[] | null,
  issues: readonly Pick<LiteratureCorpusIssue, "key" | "kind">[] = [],
): LiteratureOpenObjectTarget | null {
  const classification = classifyLiteratureOpenObjectRequest(request);
  if (classification.kind === "invalid" || classification.kind === "empty") return null;
  const { kind, page } = request;
  // Early briefing links sometimes used the filename rather than the slug.
  const key = kind === "briefing" && request.key?.endsWith(".md") &&
    !briefings?.some(item => item.slug === request.key || "literature:briefing:" + item.slug === request.key)
    ? request.key.slice(0, -3) : request.key;
  const lookupKey = key && (kind === "paper" || kind === "briefing") && !key.startsWith("literature:")
    ? `literature:${kind}:${key}` : key;
  const target = lookupLiteratureObject(lookupKey ? { ...request, key: lookupKey } : request, entries, briefings);
  // Legacy path-only messages used to allow arbitrary files under a paper's directory.
  if (!target || (!request.requestId && !kind && !key && page === undefined)) return target;
  if (kind && kind !== "material" && kind !== target.kind) return null;
  const id = target.kind === "paper" ? target.paperKey : target.slug;
  if (key !== undefined && key !== id && key !== targetContextKey(target)) return null;
  if (target.kind === "briefing") {
    return page === undefined && briefings?.filter(item => item.slug === id).length === 1 ? target : null;
  }
  const matches = entries.filter(entry => entry.key === id);
  const entry = matches[0];
  if (!entry || matches.length !== 1 || issues.some(issue => issue.key === id && issue.kind === "duplicate_key")) return null;
  // A key-only material link names the reading report. An explicit path always selects its own tab.
  if (kind === "material" && !classification.path && page === undefined) {
    if (entry.files.aiReport) return { ...target, docTab: "ai" };
    if (entry.files.humanReport) return { ...target, docTab: "human" };
  }
  if (page !== undefined && (target.docTab !== "pdf" || !entry.files.pdf)) return null;
  const path = classification.path;
  if (path && path !== normalizeRelativePath(entry.directory) && path !== paperPageContextPath(entry, target.docTab)) return null;
  return target;
}

function lookupLiteratureObject(
  request: LiteratureOpenObjectPayload,
  entries: readonly LiteratureCorpusEntry[],
  briefings: readonly Pick<LiteratureBriefingEntry, "slug" | "relativePath">[] | null,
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
