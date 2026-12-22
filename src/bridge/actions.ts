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

    case "runtime.check": {
      return checkLiteratureRuntime();
    }

    default:
      throw new PluginError("NOT_FOUND", `Unknown literature bridge action: ${action}`);
  }
}
