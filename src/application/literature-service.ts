import { promises as fs } from "node:fs";
import path from "node:path";
import {
  PluginError,
  type PluginCallerIdentity,
  type PluginMode,
  type PluginTraceRecorder,
  type WorkspaceScope,
} from "../types/plugin-contract.js";
import type { LiteratureCorpusScan } from "../domain/literature-corpus.js";
import type {
  DedupeRecordsReport,
  DownloadLiteratureResult,
  ExportAuthorNamePolicy,
  ExportFormat,
  ExportIncludeField,
  ExportLiteratureResult,
  LiteratureCitationsResult,
  ResolveLiteratureResult,
  SearchLiteratureResult,
  ValidateRecordsReport,
  VerifyPdfResult,
} from "../domain/literature.js";
import { assertInside } from "../core/filesystem.js";
import {
  scanLiteratureBriefings,
  type LiteratureBriefingsScan,
} from "../core/literature-briefings.js";
import {
  LiteratureCitationsClient,
  type CitationsLookupCommand,
} from "../core/literature-citations.js";
import { scanLiteratureCorpus, type ScanCorpusOptions } from "../core/literature-corpus.js";
import {
  downloadLiteraturePdf,
  verifyPdfIdentity,
  type DownloadCommand,
  type DownloadRuntime,
  type VerifyPdfCommand,
} from "../core/literature-download.js";
import { exportLiteratureRecords } from "../core/literature-export.js";
import {
  dedupeCanonicalRecords,
  normalizeRawRecords,
  validateCanonicalRecords,
  type NormalizeBatchResult,
  type NormalizeRecordInputItem,
} from "../core/literature-records.js";
import {
  LiteratureSourceClient,
  type LiteratureSourcesRuntime,
  type ResolveLiteratureCommand,
  type SearchLiteratureCommand,
} from "../core/literature-sources.js";
import {
  LiteratureGuidanceProvider,
  type LiteratureGuidanceQuery,
  type LiteratureGuidanceResult,
} from "../guidance/literature-guidance.js";

export type LiteratureScopeResolver = (
  input: { topicId?: string; workspaceRoot?: string },
  caller: PluginCallerIdentity,
) => Promise<WorkspaceScope>;

export interface LiteratureServiceOptions {
  sourcesRuntime?: LiteratureSourcesRuntime;
  downloadRuntime?: DownloadRuntime;
  guidanceDir?: string;
  mode?: PluginMode;
  resolveScope?: LiteratureScopeResolver;
}

export class LiteratureService {
  private readonly sources: LiteratureSourceClient;
  private readonly citationsClient: LiteratureCitationsClient;
  private readonly downloadRuntime: DownloadRuntime;
  private readonly guidanceProvider: LiteratureGuidanceProvider;
  private readonly mode: PluginMode;
  private readonly scopeResolver: LiteratureScopeResolver | undefined;

  constructor(options: LiteratureServiceOptions = {}) {
    this.sources = new LiteratureSourceClient(options.sourcesRuntime);
    this.citationsClient = new LiteratureCitationsClient(options.sourcesRuntime);
    this.downloadRuntime = options.downloadRuntime ?? {};
    this.guidanceProvider = new LiteratureGuidanceProvider(options.guidanceDir);
    this.mode = options.mode ?? "standalone";
    this.scopeResolver = options.resolveScope;
  }

  async getGuidance(
    _caller: PluginCallerIdentity,
    command: LiteratureGuidanceQuery,
    trace: PluginTraceRecorder,
    modeOverride?: PluginMode,
  ): Promise<LiteratureGuidanceResult> {
    const result = await this.guidanceProvider.query(command, modeOverride ?? this.mode);
    trace.step("literature_get_guidance", {
      mode: result.mode,
      category: command.category ?? null,
      entryId: command.entryId ?? null,
    });
    return result;
  }

  async guidanceSnapshot(modeOverride?: PluginMode) {
    return this.guidanceProvider.snapshot(modeOverride ?? this.mode);
  }

  async corpus(
    caller: PluginCallerIdentity,
    command: { topicId?: string; workspaceRoot?: string } & ScanCorpusOptions,
    trace: PluginTraceRecorder,
    resolverOverride?: LiteratureScopeResolver,
  ): Promise<LiteratureCorpusScan & { readingHint?: string }> {
    const resolver = resolverOverride ?? this.scopeResolver;
    let workspaceRoot: string;
    let scopeId: string;
    if (resolver) {
      const scope = await resolver(
        {
          ...(command.topicId === undefined ? {} : { topicId: command.topicId }),
          ...(command.workspaceRoot === undefined ? {} : { workspaceRoot: command.workspaceRoot }),
        },
        caller,
      );
      workspaceRoot = scope.workspaceRoot;
      scopeId = scope.scopeId;
    } else if (command.workspaceRoot) {
      workspaceRoot = this.assertCallerCanAccessPath(caller, command.workspaceRoot);
      scopeId = workspaceRoot;
    } else {
      throw new PluginError("INTERNAL_ERROR", "Literature corpus scan requires a workspace scope resolver or workspaceRoot");
    }

    const scan = await scanLiteratureCorpus(workspaceRoot, {
      ...(command.computeHashes === undefined ? {} : { computeHashes: command.computeHashes }),
      ...(command.group === undefined ? {} : { group: command.group }),
      ...(command.round === undefined ? {} : { round: command.round }),
    });
    const unread = scan.entries.filter(entry => entry.files.pdf && !entry.files.aiReport);
    const ready = unread.filter(e=>e.facts.identityStatus==="verified").length;
    const readingHint = scan.entries.length
      ? "当前结果中，"+(unread.length-ready)+" 篇正文应先核对身份，"+ready+" 篇已核验可精读，"+
        scan.counts.withAiReport+' 篇已有 AI 报告。'+(ready?'精读规范见 literature_get_guidance(entryId="gent_lit_corpus_practice")。':"")
      : undefined;

    trace.step("literature_corpus", {
      scopeId,
      exists: scan.exists,
      entries: scan.counts.entries,
      issues: scan.issues.length,
    });
    return readingHint ? { ...scan, readingHint } : scan;
  }

  async briefings(workspaceRoot: string): Promise<LiteratureBriefingsScan> {
    return scanLiteratureBriefings(workspaceRoot);
  }

  assertCallerCanAccessPath(caller: PluginCallerIdentity, targetPath: string): string {
    const resolved = path.resolve(targetPath);
    if (caller.allowedRoots.length === 0) return resolved;
    for (const root of caller.allowedRoots) {
      try {
        return assertInside(root, resolved);
      } catch {
        // continue checking remaining roots
      }
    }
    throw new PluginError("PERMISSION_DENIED", "Target path is outside caller allowedRoots", {
      targetPath: resolved,
      allowedRoots: [...caller.allowedRoots],
    });
  }

  async search(
    _caller: PluginCallerIdentity,
    command: SearchLiteratureCommand,
    trace: PluginTraceRecorder,
  ): Promise<SearchLiteratureResult> {
    const result = await this.sources.search(command);
    trace.step("literature_search", {
      source: command.source,
      outcome: result.sourceOutcome.outcome,
      returned: result.sourceOutcome.returned,
      httpStatus: result.sourceOutcome.httpStatus,
    });
    return result;
  }

  async resolve(
    _caller: PluginCallerIdentity,
    command: ResolveLiteratureCommand,
    trace: PluginTraceRecorder,
  ): Promise<ResolveLiteratureResult> {
    const result = await this.sources.resolve(command);
    trace.step("literature_resolve", {
      outcome: result.outcome,
      registrationAgency: result.registrationAgency,
      checkedCount: result.checkedSources.length,
    });
    return result;
  }

  async citations(
    caller: PluginCallerIdentity,
    command: CitationsLookupCommand,
    trace: PluginTraceRecorder,
  ): Promise<LiteratureCitationsResult> {
    if (command.seeds.length === 0) {
      throw new PluginError("VALIDATION_ERROR", "At least one citation seed (doi, arxivId, or pdfPath) is required");
    }
    const authorizedSeeds = command.seeds.map(seed => {
      if (!seed.doi && !seed.arxivId && !seed.pdfPath) {
        throw new PluginError("VALIDATION_ERROR", "Each citation seed must specify at least one of doi, arxivId, or pdfPath");
      }
      return {
        ...seed,
        ...(seed.pdfPath === undefined ? {} : { pdfPath: this.assertCallerCanAccessPath(caller, seed.pdfPath) }),
      };
    });
    const result = await this.citationsClient.lookup({
      ...command,
      seeds: authorizedSeeds,
    });
    trace.step("literature_citations", {
      direction: result.direction,
      seedCount: result.seedCount,
      totalReferences: result.summary.totalReferences,
      totalCitations: result.summary.totalCitations,
      uniqueCandidates: result.summary.uniqueCandidates,
      multiSeedCandidates: result.summary.multiSeedCandidates,
      failedSourceChecks: result.summary.failedSourceChecks,
    });
    return result;
  }

  normalize(
    _caller: PluginCallerIdentity,
    items: NormalizeRecordInputItem[],
    trace: PluginTraceRecorder,
  ): NormalizeBatchResult {
    const result = normalizeRawRecords(items);
    trace.step("literature_normalize", {
      inputCount: items.length,
      outputCount: result.records.length,
      warningCount: result.warnings.length,
    });
    return result;
  }

  audit(
    _caller: PluginCallerIdentity,
    command: { operation: "validate" | "dedupe"; records: Record<string, unknown>[] },
    trace: PluginTraceRecorder,
  ): ValidateRecordsReport | DedupeRecordsReport {
    if (command.operation === "validate") {
      const report = validateCanonicalRecords(command.records);
      trace.step("literature_audit", {
        operation: "validate",
        valid: report.valid,
        errors: report.summary.errors,
        warnings: report.summary.warnings,
      });
      return report;
    }
    const report = dedupeCanonicalRecords(command.records);
    trace.step("literature_audit", {
      operation: "dedupe",
      inputRecords: report.summary.input_records,
      duplicateGroups: report.summary.duplicate_groups,
      possibleDuplicates: report.summary.possible_duplicates,
    });
    return report;
  }

  async download(
    caller: PluginCallerIdentity,
    command: DownloadCommand,
    trace: PluginTraceRecorder,
  ): Promise<DownloadLiteratureResult> {
    const authorizedOutput = this.assertCallerCanAccessPath(caller, command.outputPath);
    const result = await downloadLiteraturePdf(
      { ...command, outputPath: authorizedOutput },
      this.downloadRuntime,
    );
    trace.step("literature_download", {
      downloadStatus: result.manifest.downloadStatus,
      engine: result.manifest.engine,
      failureKind: result.manifest.failureKind,
      bytes: result.manifest.bytes,
    });
    return result;
  }

  async verifyPdf(
    caller: PluginCallerIdentity,
    command: VerifyPdfCommand,
    trace: PluginTraceRecorder,
  ): Promise<VerifyPdfResult> {
    const authorizedPdf = this.assertCallerCanAccessPath(caller, command.pdfPath);
    const result = await verifyPdfIdentity({ ...command, pdfPath: authorizedPdf });
    trace.step("literature_verify_pdf", {
      outcome: result.outcome,
      matchedFields: result.matchedFields,
      mismatchedFields: result.mismatchedFields,
    });
    return result;
  }

  async exportRecords(
    caller: PluginCallerIdentity,
    command: {
      records: Record<string, unknown>[];
      format: ExportFormat;
      outputPath?: string;
      authorNamePolicy?: ExportAuthorNamePolicy;
      preferJournalForCcr?: boolean;
      includeFields?: ExportIncludeField[];
    },
    trace: PluginTraceRecorder,
  ): Promise<ExportLiteratureResult> {
    const exported = exportLiteratureRecords(command.records, command.format, {
      ...(command.authorNamePolicy === undefined ? {} : { authorNamePolicy: command.authorNamePolicy }),
      ...(command.preferJournalForCcr === undefined ? {} : { preferJournalForCcr: command.preferJournalForCcr }),
      ...(command.includeFields === undefined ? {} : { includeFields: command.includeFields }),
    });
    let writtenPath: string | null = null;
    if (command.outputPath !== undefined) {
      const authorizedOutput = this.assertCallerCanAccessPath(caller, command.outputPath);
      await fs.mkdir(path.dirname(authorizedOutput), { recursive: true });
      let handle: fs.FileHandle | undefined;
      try {
        handle = await fs.open(authorizedOutput, "wx");
        await handle.writeFile(exported.content, "utf8");
        await handle.sync();
        await handle.close();
        handle = undefined;
      } catch (error) {
        if (handle) {
          await handle.close().catch(() => undefined);
          await fs.unlink(authorizedOutput).catch(() => undefined);
        }
        const err = error as NodeJS.ErrnoException;
        if (err.code === "EEXIST") {
          throw new PluginError("VALIDATION_ERROR", `Export output already exists: ${authorizedOutput}`, {
            outputPath: authorizedOutput,
          });
        }
        throw new PluginError("INTERNAL_ERROR", `Failed to write export file: ${err.message}`, {
          outputPath: authorizedOutput,
        });
      }
      writtenPath = authorizedOutput;
    }
    trace.step("literature_export", {
      format: command.format,
      inputCount: exported.inputCount,
      outputCount: exported.outputCount,
      warningCount: exported.warnings.length,
    });
    return {
      ...exported,
      outputPath: writtenPath,
    };
  }
}
