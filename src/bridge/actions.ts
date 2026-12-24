import { promises as fs } from "node:fs";
import {libraryAction} from "./library.js";
import {locked} from "../library/storage.js";
import {syncSnapshot} from "../library/catalog.js";
import path from "node:path";
import { PluginError, type PluginMode, type WorkspaceScope } from "../types/plugin-contract.js";
import { assertInside } from "../core/filesystem.js";
import { countLiteratureBriefings, scanLiteratureBriefings } from "../core/literature-briefings.js";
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
        title: "文献台",
        metrics: [
          { label: "入库论文", value: scan.counts.entries },
          { label: "PDF 就绪", value: scan.counts.withPdf },
          { label: "AI 精读", value: scan.counts.withAiReport },
        ],
      };
    }

    case "object.preview": {
      const kind = typeof input.kind === "string" ? input.kind : "";
      const key = typeof input.key === "string" ? input.key.trim() : "";
      const rawPath = typeof input.path === "string" ? input.path.replaceAll("\\", "/").trim() : "";
      const page = typeof input.page === "number" && Number.isInteger(input.page) && input.page > 0 ? input.page : undefined;
      if (rawPath) {
        const lower = rawPath.toLowerCase();
        if (lower.endsWith(".pdf")) {
          return { preview: { kind: "pdf", title: key || rawPath.split("/").pop() || "论文 PDF", path: rawPath, page } };
        }
        if (lower.endsWith(".md") || lower.endsWith(".markdown")) {
          return { preview: { kind: "markdown", title: key || rawPath.split("/").pop() || "文献材料", path: rawPath } };
        }
      }
      if (kind === "briefing" && key) {
        const rel = key.endsWith(".md") ? `literature/briefings/${key}` : `literature/briefings/${key}.md`;
        return { preview: { kind: "markdown", title: key, subtitle: "领域简报", path: rel } };
      }
      if (key) {
        const scan = await scanLiteratureCorpus(scope.workspaceRoot);
        const entry = scan.entries.find((e) => e.key === key);
        if (entry) {
          const title = entry.name || entry.key;
          const subtitle = [entry.keyInfo.venue, entry.keyInfo.year].filter(Boolean).join(" · ") || undefined;
          const base = entry.directory.replaceAll("\\", "/").replace(/\/+$/, "");
          if (kind === "material" && entry.files.aiReport) {
            return { preview: { kind: "markdown", title, subtitle, path: `${base}/report-ai.md` } };
          }
          if (entry.files.pdf || entry.pdfFile || entry.looseFile) {
            const pdfName = entry.looseFile || entry.pdfFile || "paper.pdf";
            return { preview: { kind: "pdf", title, subtitle, path: `${base}/${pdfName}`, page } };
          }
          if (entry.files.aiReport) {
            return { preview: { kind: "markdown", title, subtitle, path: `${base}/report-ai.md` } };
          }
        }
      }
      return { preview: null };
    }

    case "runtime.check": {
      return checkLiteratureRuntime();
    }

    default:
      throw new PluginError("NOT_FOUND", `Unknown literature bridge action: ${action}`);
  }
}
