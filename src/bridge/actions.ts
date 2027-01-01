import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import {backgroundAction, libraryAction} from "./library.js";
import {locked, within} from "../library/storage.js";
import {scanLibrary, syncSnapshot} from "../library/catalog.js";
import path from "node:path";
import {
  PluginError,
  type ArtifactAssetSnapshot,
  type ArtifactWorkspaceDescriptor,
  type ArtifactWorkspaceSummary,
  type PluginMode,
  type WorkspaceScope,
} from "../types/plugin-contract.js";
import { PAPER_WORKSPACE_SUBDIRS, type LiteratureCorpusEntry } from "../domain/literature-corpus.js";
import { assertInside } from "../core/filesystem.js";
import { countLiteratureBriefings, listBriefingLocations, scanLiteratureBriefings } from "../core/literature-briefings.js";
import {
  classifyLiteratureOpenObjectRequest,
  paperPageContextPath,
  resolveLiteratureOpenObject,
  type LiteratureOpenObjectPayload,
} from "../domain/literature-links.js";
import { scanLiteratureCorpus } from "../core/literature-corpus.js";
import { checkLiteratureRuntime } from "../core/runtime-check.js";
import {
  LiteratureGuidanceProvider,
  type ResetLiteratureGuidanceEntryInput,
  type SaveLiteratureGuidanceEntryInput,
} from "../guidance/literature-guidance.js";

function literatureInside(workspaceRoot: string, relativePath: string): string {
  const corpusRoot = path.resolve(workspaceRoot, "literature");
  const normalized = relativePath.replaceAll("\\", "/").replace(/^\/+/, "");
  const target = normalized.startsWith("literature/")
    ? path.resolve(workspaceRoot, normalized)
    : path.resolve(corpusRoot, normalized);
  return assertInside(corpusRoot, target);
}

function normalizeWorkspaceRelPath(rawPath: string): string | null {
  const trimmed = rawPath.replaceAll("\\", "/").trim().replace(/^\.\//, "").replace(/\/+$/, "");
  if (!trimmed) return null;
  if (trimmed.startsWith("/") || /^[a-zA-Z]:/.test(trimmed) || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    return null;
  }
  const parts = trimmed.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) return null;
  if (parts[0] !== "literature") return null;
  return parts.join("/");
}

async function readPaperWorkspaceDescriptor(
  workspaceRoot: string,
  entry: LiteratureCorpusEntry,
): Promise<ArtifactWorkspaceDescriptor | null> {
  if (entry.looseFile) return null;
  const relativeDir = entry.directory.replaceAll("\\", "/").replace(/\/+$/, "");
  const normalized = normalizeWorkspaceRelPath(relativeDir);
  if (!normalized || !normalized.startsWith("literature/papers/")) return null;

  const absoluteDir = await within(workspaceRoot, ...normalized.split("/"));
  const dirStat = await fs.lstat(absoluteDir).catch(() => null);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;

  const readmePath = `${normalized}/README.md`;
  const recordPath = `${normalized}/record.json`;

  const statRegularFile = async (name: string) => {
    try {
      const target = await within(workspaceRoot, ...normalized.split("/"), name);
      const st = await fs.lstat(target);
      return !st.isSymbolicLink() && st.isFile() ? st : null;
    } catch {
      return null;
    }
  };

  const readmeStat = await statRegularFile("README.md");
  const recordStat = await statRegularFile("record.json");
  const aiStat = await statRegularFile("report-ai.md");
  const humanStat = await statRegularFile("report-human.md");
  const pdfName = entry.pdfFile || "paper.pdf";
  const pdfStat = await statRegularFile(pdfName);

  const mtimes = [readmeStat, recordStat, aiStat, humanStat, pdfStat]
    .filter((s): s is NonNullable<typeof s> => s !== null)
    .map((s) => s.mtimeMs);
  const updatedAt = mtimes.length > 0 ? new Date(Math.max(...mtimes)).toISOString() : undefined;

  let linkedRunIds: string[] = [];
  if (recordStat) {
    try {
      const raw = await fs.readFile(path.join(absoluteDir, "record.json"), "utf8");
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, "")) as Record<string, unknown>;
      if (parsed && Array.isArray(parsed.linkedRuns)) {
        linkedRunIds = parsed.linkedRuns
          .map((item) => (item && typeof item === "object" && typeof (item as { runId?: unknown }).runId === "string"
            ? (item as { runId: string }).runId.trim()
            : ""))
          .filter(Boolean);
      }
    } catch {
      // Malformed record.json should not crash workspace inspection
    }
  }

  const subdirs = await Promise.all(
    PAPER_WORKSPACE_SUBDIRS.map(async (item) => {
      let exists = false;
      try {
        const subTarget = await within(workspaceRoot, ...normalized.split("/"), item.name);
        const st = await fs.lstat(subTarget);
        exists = !st.isSymbolicLink() && st.isDirectory();
      } catch {
        exists = false;
      }
      return { name: item.name, purpose: item.purpose, exists };
    }),
  );

  const recentSummary = entry.summary ?? entry.reading?.note ?? undefined;

  return {
    pluginId: "literature",
    kind: "paper",
    key: entry.key,
    title: entry.name || entry.key,
    relativeDir: normalized,
    absoluteDir,
    readmePath,
    readmeExists: readmeStat !== null,
    recordPath,
    subdirs,
    linkedRunIds,
    ...(recentSummary ? { recentSummary } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };
}

function cleanDoi(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "");
  return cleaned || undefined;
}

function formatGb7714Citation(input: {
  authors: string[];
  title: string;
  venue?: string | undefined;
  year?: string | number | undefined;
  doi?: string | undefined;
}): string {
  const cleanAuthors = input.authors.map((a) => a.trim().replace(/[.,，。]+$/, "")).filter(Boolean);
  const title = input.title.trim().replace(/[.。]+$/, "");
  const venue = input.venue?.trim().replace(/[.,，。]+$/, "") || undefined;
  const year = input.year !== undefined && String(input.year).trim() !== ""
    ? String(input.year).trim()
    : undefined;
  const doi = cleanDoi(input.doi);

  let authorPart = "";
  if (cleanAuthors.length > 0) {
    const isCjk = /[\u4e00-\u9fff]/.test(cleanAuthors.join(" "));
    if (cleanAuthors.length > 3) {
      authorPart = `${cleanAuthors.slice(0, 3).join(", ")}, ${isCjk ? "等" : "et al"}`;
    } else {
      authorPart = cleanAuthors.join(", ");
    }
  }

  const head = authorPart ? `${authorPart}. ${title}[J]` : `${title}[J]`;
  const sourceParts: string[] = [];
  if (venue && year) {
    sourceParts.push(`${venue}, ${year}`);
  } else if (venue) {
    sourceParts.push(venue);
  } else if (year) {
    sourceParts.push(year);
  }

  let result = sourceParts.length > 0 ? `${head}. ${sourceParts.join(". ")}.` : `${head}.`;
  if (doi) {
    result += ` DOI:${doi}`;
  }
  return result;
}

function computeAssetRevision(input: {
  key: string;
  title: string;
  authors: string[];
  year?: string | number | undefined;
  venue?: string | undefined;
  doi?: string | undefined;
  summary?: string | undefined;
  pdfPath?: string | undefined;
}): string {
  const canonical = JSON.stringify({
    key: input.key,
    title: input.title,
    authors: input.authors,
    year: input.year ?? null,
    venue: input.venue ?? null,
    doi: input.doi ?? null,
    summary: input.summary ?? null,
    pdfPath: input.pdfPath ?? null,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

async function resolvePaperEntry(
  workspaceRoot: string,
  input: Record<string, unknown>,
  actionName: string,
): Promise<LiteratureCorpusEntry | null> {
  const kind = typeof input.kind === "string" ? input.kind.trim() : "";
  if (kind && kind !== "paper" && !(kind === "material" && actionName === "object.workspace")) return null;

  const rawKey = typeof input.key === "string" ? input.key.trim() : "";
  const key = rawKey.startsWith("literature:paper:") ? rawKey.slice("literature:paper:".length) : rawKey;
  const rawPath = typeof input.path === "string" ? input.path.trim() : "";
  if (kind === "material" && (rawKey.startsWith("literature:briefing:") ||
    normalizeWorkspaceRelPath(rawPath)?.startsWith("literature/briefings/"))) return null;

  let normalizedPath: string | null = null;
  if (rawPath) {
    normalizedPath = normalizeWorkspaceRelPath(rawPath);
    if (!normalizedPath || !normalizedPath.startsWith("literature/papers/")) {
      throw new PluginError("PERMISSION_DENIED", `Invalid or out-of-bounds paper path for ${actionName}`);
    }
    // Reject symlinks/junctions anywhere along the supplied path.
    await within(workspaceRoot, ...normalizedPath.split("/"));
  }

  if (!key && !normalizedPath) {
    throw new PluginError("VALIDATION_ERROR", `Missing key or path for ${actionName}`);
  }

  const scan = await scanLibrary(workspaceRoot);
  const candidates = scan.entries.filter((e) => !e.looseFile && (!key || e.key === key));
  if (key && candidates.length !== 1) return null;
  const matches = candidates.filter((e) => {
    if (!normalizedPath) return true;
    const dir = e.directory.replaceAll("\\", "/").replace(/\/+$/, "");
    return normalizedPath === dir || normalizedPath.startsWith(`${dir}/`);
  });
  const match = matches.length === 1 ? matches[0] : undefined;
  return match && !scan.issues.some(issue => issue.kind === "duplicate_key" && issue.key === match.key) ? match : null;
}

async function readPaperAssetSnapshot(
  workspaceRoot: string,
  entry: LiteratureCorpusEntry,
): Promise<ArtifactAssetSnapshot | null> {
  if (entry.looseFile) return null;
  const relativeDir = entry.directory.replaceAll("\\", "/").replace(/\/+$/, "");
  const normalized = normalizeWorkspaceRelPath(relativeDir);
  if (!normalized || !normalized.startsWith("literature/papers/")) return null;

  const absoluteDir = await within(workspaceRoot, ...normalized.split("/"));
  const dirStat = await fs.lstat(absoluteDir).catch(() => null);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;

  const statRegularFile = async (name: string) => {
    try {
      const target = await within(workspaceRoot, ...normalized.split("/"), name);
      const st = await fs.lstat(target);
      return !st.isSymbolicLink() && st.isFile() ? st : null;
    } catch {
      return null;
    }
  };

  const readmeStat = await statRegularFile("README.md");
  const recordStat = await statRegularFile("record.json");
  const aiStat = await statRegularFile("report-ai.md");
  const humanStat = await statRegularFile("report-human.md");
  const pdfName = entry.pdfFile || "paper.pdf";
  const pdfStat = await statRegularFile(pdfName);

  let record: Record<string, unknown> = {};
  if (recordStat) {
    try {
      const raw = await fs.readFile(path.join(absoluteDir, "record.json"), "utf8");
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, "")) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        record = parsed as Record<string, unknown>;
      }
    } catch {
      // Malformed record.json falls back cleanly to corpus scan fields
    }
  }

  const title = (typeof record.title === "string" && record.title.trim())
    || entry.name
    || entry.key;

  const rawAuthors = Array.isArray(record.authors)
    ? record.authors.map((a) => (typeof a === "string" ? a.trim() : "")).filter(Boolean)
    : [];
  const authors = rawAuthors.length > 0
    ? rawAuthors
    : entry.keyInfo.authors.map((a) => a.trim()).filter(Boolean);

  const rawYear = record.year;
  const year: string | number | undefined = typeof rawYear === "number" && Number.isFinite(rawYear)
    ? rawYear
    : typeof rawYear === "string" && rawYear.trim()
      ? rawYear.trim()
      : entry.keyInfo.year ?? undefined;

  const venue = (typeof record.venue === "string" && record.venue.trim())
    || entry.keyInfo.venue
    || undefined;

  const doi = cleanDoi(typeof record.doi === "string" ? record.doi : entry.keyInfo.doi);

  const summary = (typeof record.summary === "string" && record.summary.trim())
    || entry.summary
    || undefined;

  const pdfPath = pdfStat ? `${normalized}/${pdfName}` : undefined;

  const mtimes = [readmeStat, recordStat, aiStat, humanStat, pdfStat]
    .filter((s): s is NonNullable<typeof s> => s !== null)
    .map((s) => s.mtimeMs);
  const updatedAt = mtimes.length > 0 ? new Date(Math.max(...mtimes)).toISOString() : undefined;

  const formattedGb7714 = formatGb7714Citation({
    authors,
    title,
    venue,
    year,
    doi,
  });

  const revisionSha256 = computeAssetRevision({
    key: entry.key,
    title,
    authors,
    year,
    venue,
    doi,
    summary,
    pdfPath,
  });

  return {
    uri: `dashbear://plugin/literature/paper/${encodeURIComponent(entry.key)}`,
    pluginId: "literature",
    kind: "paper",
    key: entry.key,
    title,
    revisionSha256,
    ...(updatedAt ? { updatedAt } : {}),
    workspaceDir: normalized,
    readmePath: `${normalized}/README.md`,
    citation: {
      formattedGb7714,
      authors,
      ...(year !== undefined ? { year } : {}),
      ...(venue ? { venue } : {}),
      ...(doi ? { doi } : {}),
      ...(pdfPath ? { pdfPath } : {}),
      ...(summary ? { summary } : {}),
    },
  };
}

/**
 * Shared bridge action dispatcher used identically by the embedded host shell
 * and the literature standalone HTTP server.
 */
export async function handleLiteratureBridgeAction(
  scope: WorkspaceScope,
  action: string,
  payload: unknown,
  mode: PluginMode = "embedded",
): Promise<unknown> {
  const input = (payload && typeof payload === "object" && !Array.isArray(payload))
    ? (payload as Record<string, unknown>)
    : {};

  if (mode === "embedded" && action.startsWith("background."))
    return backgroundAction(scope.workspaceRoot, action, payload);
  if(action.startsWith("library.")) return libraryAction(scope,action,input);
  switch (action) {
    case "corpus.scan": {
      const scan = await scanLiteratureCorpus(scope.workspaceRoot, {
        ...(typeof input.group === "string" && input.group ? { group: input.group } : {}),
        ...(typeof input.round === "number" ? { round: input.round } : {}),
        computeHashes: input.computeHashes === true,
      });
      return scan;
    }

    case "briefings.list": {
      if (input.countOnly === true) return { count: await countLiteratureBriefings(scope.workspaceRoot) };
      return scanLiteratureBriefings(scope.workspaceRoot);
    }

    case "record.read": {
      const directory = typeof input.directory === "string" ? input.directory : "";
      if (!directory) throw new PluginError("VALIDATION_ERROR", "Missing directory for record.read");
      const target = literatureInside(scope.workspaceRoot, `${directory}/record.json`);
      try {
        const raw = await fs.readFile(target, "utf8");
        const parsed = JSON.parse(raw) as unknown;
        return {
          exists: true,
          record: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null,
          raw,
        };
      } catch (error) {
        const err = error as NodeJS.ErrnoException;
        if (err.code === "ENOENT") return { exists: false, record: null, raw: "" };
        return { exists: true, record: null, raw: "", error: err.message };
      }
    }

    case "readme.read": {
      const target = literatureInside(scope.workspaceRoot, "README.md");
      try {
        const content = await fs.readFile(target, "utf8");
        return { exists: true, content, relativePath: "literature/README.md" };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return { exists: false, content: "", relativePath: "literature/README.md" };
        }
        throw error;
      }
    }

    case "readme.sync": return locked(scope.workspaceRoot,()=>syncSnapshot(scope.workspaceRoot));
    case "guidance.snapshot":
    case "guidance.getSnapshot": {
      return new LiteratureGuidanceProvider({ expert: input.expert === true }).snapshot(mode);
    }

    case "guidance.saveEntry": {
      return new LiteratureGuidanceProvider({ expert: input.expert === true }).saveEntry(
        input as SaveLiteratureGuidanceEntryInput,
        mode,
      );
    }

    case "guidance.resetEntry": {
      return new LiteratureGuidanceProvider({ expert: input.expert === true }).resetEntry(
        input as ResetLiteratureGuidanceEntryInput,
        mode,
      );
    }

    case "overview.summary": {
      const scan = await scanLiteratureCorpus(scope.workspaceRoot);
      return {
        title: "文献",
        metrics: [
          { label: "入库论文", value: scan.counts.entries },
          { label: "PDF 就绪", value: scan.counts.withPdf },
          { label: "AI 精读", value: scan.counts.withAiReport },
        ],
      };
    }

    case "object.workspace": {
      const entry = await resolvePaperEntry(scope.workspaceRoot, input, "object.workspace");
      if (!entry) return null;
      return readPaperWorkspaceDescriptor(scope.workspaceRoot, entry);
    }

    case "object.asset": {
      const entry = await resolvePaperEntry(scope.workspaceRoot, input, "object.asset");
      if (!entry) return null;
      return readPaperAssetSnapshot(scope.workspaceRoot, entry);
    }

    case "object.workspaces": {
      const query = typeof input.query === "string" ? input.query.trim().toLowerCase() : "";
      const limit = typeof input.limit === "number" && Number.isInteger(input.limit) && input.limit > 0
        ? input.limit
        : undefined;
      const scan = await scanLiteratureCorpus(scope.workspaceRoot);
      const items: ArtifactWorkspaceSummary[] = [];
      for (const entry of scan.entries) {
        if (entry.looseFile) continue;
        const descriptor = await readPaperWorkspaceDescriptor(scope.workspaceRoot, entry).catch(() => null);
        if (!descriptor) continue;
        if (query) {
          const haystack = [descriptor.key, descriptor.title, descriptor.recentSummary ?? ""]
            .join(" ")
            .toLowerCase();
          if (!haystack.includes(query)) continue;
        }
        items.push({
          pluginId: descriptor.pluginId,
          kind: descriptor.kind,
          key: descriptor.key,
          title: descriptor.title,
          relativeDir: descriptor.relativeDir,
          readmePath: descriptor.readmePath,
          readmeExists: descriptor.readmeExists,
          ...(descriptor.updatedAt ? { updatedAt: descriptor.updatedAt } : {}),
          ...(descriptor.recentSummary ? { recentSummary: descriptor.recentSummary } : {}),
        });
      }
      items.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
      return { items: limit !== undefined ? items.slice(0, limit) : items };
    }

    case "object.preview": {
      const request: LiteratureOpenObjectPayload = input;
      const { kind } = classifyLiteratureOpenObjectRequest(request);
      if (kind === "invalid" || kind === "empty") return { preview: null };
      const root = scope.workspaceRoot;
      const [scan, briefings] = await Promise.all([
        kind === "briefing" ? null : scanLibrary(root),
        kind === "paper" ? [] : within(root, "literature", "briefings").then(() => listBriefingLocations(root)),
      ]);
      const entries = scan?.entries ?? [];
      const target = resolveLiteratureOpenObject(request, entries, briefings, scan?.issues);
      if (!target) return { preview: null };
      if (target.kind === "briefing") {
        const { relativePath } = briefings.find(item => item.slug === target.slug)!;
        await within(root, ...relativePath.split("/"));
        return { preview: { kind: "markdown", title: target.slug, subtitle: "领域简报", path: relativePath } };
      }
      const entry = entries.find(item => item.key === target.paperKey)!;
      const path = paperPageContextPath(entry, target.docTab);
      if (!path || target.docTab === "record" || (target.docTab === "pdf" && !entry.files.pdf)) {
        return { preview: null };
      }
      await within(root, ...path.split("/"));
      const title = entry.name || entry.key;
      const subtitle = [entry.keyInfo.venue, entry.keyInfo.year].filter(Boolean).join(" · ") || undefined;
      return { preview: target.docTab === "pdf"
        ? { kind: "pdf", title, subtitle, path, page: request.page }
        : { kind: "markdown", title, subtitle, path } };
    }

    case "runtime.check": {
      return checkLiteratureRuntime();
    }

    default:
      throw new PluginError("NOT_FOUND", `Unknown literature bridge action: ${action}`);
  }
}
