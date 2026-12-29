import { errorCategoryValues, gapKinds } from "../domain/literature-gap.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  PluginError,
  type PluginCallerIdentity,
  type PluginMode,
  type PluginTraceRecorder,
  type PluginTraceSink,
} from "../types/plugin-contract.js";
import type { LiteratureScopeResolver, LiteratureService } from "../application/literature-service.js";
import { cliAccessSchema } from "../cli/entry.js";
import { readingDepths, triageValues } from "../core/attention.js";
import { literatureCorpusCategoryValues } from "../domain/literature-corpus.js";
import {
  citationDirectionValues,
  citationSourceValues,
  downloadFailureKindValues,
  evidenceTypeValues,
  exportAuthorNamePolicyValues,
  exportFormatValues,
  exportIncludeFieldValues,
  literatureSourceValues,
  normalizeSourceValues,
  paperIdentityStatusValues,
  resolveOutcomeValues,
  searchOutcomeStatusValues,
  verifyPdfOutcomeValues,
  verifyPdfStatusDetailValues,
} from "../domain/literature.js";

const anyRecordSchema = z.record(z.string(), z.unknown());

class LocalTraceRecorder implements PluginTraceRecorder {
  readonly traceId = randomUUID();
  private readonly startedAt = new Date();
  private readonly steps: Array<{ name: string; at: string; detail?: Record<string, unknown> }> = [];

  constructor(
    private readonly sink: PluginTraceSink,
    private readonly tool: string,
    private readonly caller: PluginCallerIdentity,
    private readonly inputSummary: unknown,
  ) {}

  step(name: string, detail?: Record<string, unknown>): void {
    this.steps.push({ name, at: new Date().toISOString(), ...(detail ? { detail } : {}) });
  }

  async success(resultSummary: unknown): Promise<void> {
    const finishedAt = new Date();
    await this.sink.write({
      traceId: this.traceId,
      tool: this.tool,
      callerId: this.caller.id,
      callerKind: this.caller.kind,
      startedAt: this.startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs: finishedAt.getTime() - this.startedAt.getTime(),
      ok: true,
      inputSummary: this.inputSummary,
      resultSummary,
      steps: this.steps,
    });
  }

  async failure(error: NormalizedPluginError): Promise<void> {
    const finishedAt = new Date();
    await this.sink.write({
      traceId: this.traceId,
      tool: this.tool,
      callerId: this.caller.id,
      callerKind: this.caller.kind,
      startedAt: this.startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs: finishedAt.getTime() - this.startedAt.getTime(),
      ok: false,
      inputSummary: this.inputSummary,
      error: {
        code: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      },
      steps: this.steps,
    });
  }
}

interface NormalizedPluginError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

function normalizePluginError(error: unknown): NormalizedPluginError {
  if (error instanceof PluginError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    };
  }
  if (error && typeof error === "object" && "code" in error && "message" in error) {
    const e = error as { code?: unknown; message?: unknown; details?: unknown };
    return {
      code: typeof e.code === "string" ? e.code : "INTERNAL_ERROR",
      message: typeof e.message === "string" ? e.message : String(error),
      ...(e.details && typeof e.details === "object" ? { details: e.details as Record<string, unknown> } : {}),
    };
  }
  if (error instanceof Error) {
    return { code: "INTERNAL_ERROR", message: error.message };
  }
  return { code: "INTERNAL_ERROR", message: String(error) };
}

async function safelyWriteTrace(write: () => Promise<void>): Promise<void> {
  try {
    await write();
  } catch (error) {
    console.error("Failed to write literature MCP trace", error);
  }
}

function toolResult(output: unknown, traceId: string) {
  return {
    content: [{
      type: "text" as const,
      text: JSON.stringify({ ...(output as Record<string, unknown>), traceId }),
    }],
    structuredContent: { ...(output as Record<string, unknown>), traceId },
  };
}

function toolError(error: NormalizedPluginError, traceId: string) {
  const details = error.details === undefined ? "" : ` details=${JSON.stringify(error.details)}`;
  return {
    content: [{
      type: "text" as const,
      text: `${error.code}: ${error.message}${details} (traceId=${traceId})`,
    }],
    isError: true as const,
    failure:error,traceId,
  };
}

const guidanceEntryMetaSchema = z.object({
  id: z.string(),
  categoryId: z.string(),
  slug: z.string(),
  title: z.string(),
  summary: z.string(),
  taskTypes: z.array(z.string()),
  stages: z.array(z.string()),
  artifactTypes: z.array(z.string()),
  triggers: z.array(z.string()),
  prerequisites: z.array(z.string()),
  acceptanceChecks: z.array(z.string()),
  fileName: z.string(),
  builtin: z.boolean().optional(),
  overridden: z.boolean().optional(),
  status: z.enum(["active", "disabled", "archived"]).optional(),
  updatedAt: z.string().optional(),
});

const guidanceEntryFullSchema = guidanceEntryMetaSchema.extend({
  content: z.string(),
  builtinContent: z.string().optional(),
});

const guidanceCategorySchema = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  description: z.string(),
  useWhen: z.string(),
  taskTypes: z.array(z.string()),
});

export const literatureGuidanceOutputSchema = z.object({
  cli: cliAccessSchema.optional(),
  traceId: z.string(),
  mode: z.enum(["bootstrap", "category", "entry"]),
  plugin: z.literal("literature"),
  philosophy: z.string().optional(),
  entry: guidanceEntryFullSchema.optional(),
  entryIndex: z.array(guidanceEntryMetaSchema.pick({ id: true, title: true, summary: true, triggers: true })),
  categories: z.array(guidanceCategorySchema),
  entries: z.array(guidanceEntryFullSchema).optional(),
  instructions: z.array(z.string()),
});

export const searchOutputSchema = z.object({
  traceId: z.string(),
  sourceOutcome: z.object({
    source: z.enum(literatureSourceValues),
    endpoint: z.string(),
    startedAt: z.string(),
    finishedAt: z.string(),
    httpStatus: z.number().int().nullable(),
    requested: z.number().int().nonnegative(),
    returned: z.number().int().nonnegative(),
    totalHits: z.number().int().nonnegative().nullable(),
    outcome: z.enum(searchOutcomeStatusValues),
    retryCount: z.number().int().nonnegative(),
    retryAfter: z.string().nullable(),
    errorCategory: z.enum(errorCategoryValues).nullable(),
    note: z.string().nullable(),
    recoverableToday: z.boolean().optional(),
    recommendedFallbackSources: z.array(z.enum(literatureSourceValues)).optional(),
    coverageHint: z.string().nullable().optional(),
  }),
  records: z.array(anyRecordSchema),
});

const citationEntrySchema = z.object({
  direction: z.enum(["reference", "citation"]),
  source: z.enum(citationSourceValues),
  title: z.string().nullable(),
  authors: z.array(z.string()),
  year: z.number().int().nullable(),
  venue: z.string().nullable(),
  doi: z.string().nullable(),
  arxivId: z.string().nullable(),
  url: z.string().nullable(),
  citationCount: z.number().int().nonnegative().nullable(),
  unstructured: z.string().nullable(),
  isInfluential: z.boolean().nullable(),
});

const citationSourceOutcomeSchema = z.object({
  direction: z.enum(["references", "citations"]),
  source: z.enum(citationSourceValues),
  endpoint: z.string(),
  httpStatus: z.number().int().nullable(),
  returned: z.number().int().nonnegative(),
  outcome: z.enum(searchOutcomeStatusValues),
  retryCount: z.number().int().nonnegative(),
  retryAfter: z.string().nullable(),
  errorCategory: z.enum(errorCategoryValues).nullable(),
  note: z.string().nullable(),
  recoverableToday: z.boolean().optional(),
});

export const citationsOutputSchema = z.object({
  traceId: z.string(),
  direction: z.enum(citationDirectionValues),
  seedCount: z.number().int().nonnegative(),
  seedResults: z.array(z.object({
    seedIndex: z.number().int().nonnegative(),
    seedLabel: z.string(),
    normalizedIdentifiers: z.object({
      doi: z.string().nullable(),
      arxivId: z.string().nullable(),
      arxivBaseId: z.string().nullable(),
      pdfPath: z.string().nullable(),
    }),
    sourceOutcomes: z.array(citationSourceOutcomeSchema),
    references: z.array(citationEntrySchema),
    citations: z.array(citationEntrySchema),
    counts: z.object({
      references: z.number().int().nonnegative(),
      citations: z.number().int().nonnegative(),
    }),
  })),
  coCitations: z.array(z.object({
    canonicalKey: z.string(),
    title: z.string().nullable(),
    authors: z.array(z.string()),
    year: z.number().int().nullable(),
    venue: z.string().nullable(),
    doi: z.string().nullable(),
    arxivId: z.string().nullable(),
    url: z.string().nullable(),
    citationCount: z.number().int().nonnegative().nullable(),
    unstructured: z.string().nullable(),
    seedCount: z.number().int().positive(),
    referenceSeedCount: z.number().int().nonnegative(),
    citationSeedCount: z.number().int().nonnegative(),
    linkedSeeds: z.array(z.object({
      seedLabel: z.string(),
      direction: z.enum(["reference", "citation"]),
    })),
    sources: z.array(z.enum(citationSourceValues)),
  })),
  summary: z.object({
    totalReferences: z.number().int().nonnegative(),
    totalCitations: z.number().int().nonnegative(),
    uniqueCandidates: z.number().int().nonnegative(),
    multiSeedCandidates: z.number().int().nonnegative(),
    skippedSelfLinks: z.number().int().nonnegative(),
    failedSourceChecks: z.number().int().nonnegative(),
  }),
});

export const resolveOutputSchema = z.object({
  traceId: z.string(),
  outcome: z.enum(resolveOutcomeValues),
  normalizedIdentifiers: z.object({
    doi: z.string().nullable(),
    arxivId: z.string().nullable(),
    arxivBaseId: z.string().nullable(),
    pmid: z.string().nullable(),
  }),
  registrationAgency: z.string().nullable(),
  handleExists: z.boolean().nullable(),
  cslTitle: z.string().nullable(),
  matchBasis: z.string().nullable(),
  checkedSources: z.array(z.object({
    source: z.string(),
    endpoint: z.string(),
    httpStatus: z.number().int().nullable(),
    status: z.enum(["matched", "miss", "unavailable"]),
    note: z.string().optional(),
  })),
  candidates: z.array(z.object({
    source: z.string(),
    title: z.string().nullable(),
    authors: z.array(z.string()),
    year: z.number().int().nullable(),
    venue: z.string().nullable(),
    doi: z.string().nullable(),
    arxivId: z.string().nullable(),
    pmid: z.string().nullable(),
    url: z.string().nullable(),
    raw: anyRecordSchema.optional(),
  })),
  note: z.string(),
});

export const normalizeOutputSchema = z.object({
  traceId: z.string(),
  records: z.array(anyRecordSchema),
  warnings: z.array(z.object({
    index: z.number().int().nonnegative(),
    field: z.string(),
    message: z.string(),
  })),
});

const auditDiagnosticSchema = z.object({
  code: z.string(),
  field: z.string(),
  message: z.string(),
  severity: z.enum(["error", "warning", "high_risk"]).optional(),
});

const auditWarningSummaryItemSchema = z.object({
  code: z.string(),
  field: z.string(),
  count: z.number().int().nonnegative(),
  recordIndices: z.array(z.number().int().nonnegative()),
  severity: z.enum(["warning", "high_risk"]),
  hint: z.string().optional(),
});

export const auditOutputSchema = z.object({
  traceId: z.string(),
  operation: z.enum(["validate", "dedupe"]),
  valid: z.boolean().optional(),
  exitCode: z.union([z.literal(0), z.literal(1)]).optional(),
  records: z.array(z.object({
    index: z.number().int().nonnegative(),
    valid: z.boolean(),
    errors: z.array(auditDiagnosticSchema),
    warnings: z.array(auditDiagnosticSchema),
  })).optional(),
  warningSummary: z.array(auditWarningSummaryItemSchema).optional(),
  highRiskWarnings: z.array(auditDiagnosticSchema.extend({
    index: z.number().int().nonnegative(),
  })).optional(),
  auto_merged: z.literal(0).optional(),
  groups: z.array(z.object({
    group_index: z.number().int().nonnegative(),
    key: z.string(),
    relation: z.enum(["same_doi", "same_arxiv", "same_pmid", "multi_identifier"]),
    source_indices: z.array(z.number().int().nonnegative()),
    matched_by: z.array(z.object({
      identifier: z.enum(["doi", "arxiv_id", "pubmed_id"]),
      value: z.string(),
      source_indices: z.array(z.number().int().nonnegative()),
    })),
    arxiv_versions: z.array(z.object({
      source_index: z.number().int().nonnegative(),
      arxiv_id: z.string(),
      version: z.string(),
    })),
    conflicts: z.array(z.object({
      group_index: z.number().int().nonnegative(),
      field: z.string(),
      kept_value: z.unknown(),
      values: z.array(z.object({
        value: z.unknown(),
        source_indices: z.array(z.number().int().nonnegative()),
      })),
      source_indices: z.array(z.number().int().nonnegative()),
    })),
    merged_preview: anyRecordSchema,
  })).optional(),
  possible_duplicates: z.array(z.object({
    reason: z.literal("normalized_title"),
    normalized_title: z.string(),
    source_indices: z.array(z.array(z.number().int().nonnegative())),
    titles: z.array(z.string()),
    note: z.string(),
  })).optional(),
  conflicts: z.array(z.object({
    group_index: z.number().int().nonnegative(),
    field: z.string(),
    kept_value: z.unknown(),
    values: z.array(z.object({
      value: z.unknown(),
      source_indices: z.array(z.number().int().nonnegative()),
    })),
    source_indices: z.array(z.number().int().nonnegative()),
  })).optional(),
  summary: anyRecordSchema,
});

const verifyPdfCoreSchema = z.object({
  outcome: z.enum(verifyPdfOutcomeValues),
  statusDetail: z.enum(verifyPdfStatusDetailValues),
  ocrRequired: z.boolean(),
  pdfPath: z.string(),
  pdfVerificationStatus: z.enum(["valid_pdf", "invalid_pdf"]),
  found: z.object({
    title: z.string().nullable(),
    authors: z.array(z.string()),
    doi: z.string().nullable(),
    arxivId: z.string().nullable(),
  }),
  matchedFields: z.array(z.string()),
  mismatchedFields: z.array(z.string()),
  missingInPdfFields: z.array(z.string()),
  evidence: z.array(z.object({
    source: z.string(),
    strength: z.enum(["strong", "medium", "weak"]),
    page: z.number().int().nonnegative(),
    field: z.string(),
    snippet: z.string(),
  })),
  note: z.string(),
});

export const downloadOutputSchema = z.object({
  traceId: z.string(),
  path: z.string().nullable(),
  quarantinedPath: z.string().nullable().optional(),
  manifest: z.object({
    downloadStatus: z.enum(["downloaded", "verification_required", "failed"]),
    requestedUrl: z.string(),
    finalUrl: z.string().nullable(),
    httpStatus: z.number().int().nullable(),
    contentType: z.string().nullable(),
    bytes: z.number().int().nonnegative().nullable(),
    sha256: z.string().nullable(),
    pdfVerificationStatus: z.enum(["valid_pdf", "invalid_or_missing"]),
    paperIdentityStatus: z.enum(paperIdentityStatusValues),
    engine: z.enum(["browser", "http"]),
    candidatesTried: z.array(z.string()),
    failureKind: z.enum(downloadFailureKindValues).nullable(),
    errorCategory: z.enum(errorCategoryValues).nullable().optional(),
    retryAfter: z.string().nullable().optional(),
    errorMessage: z.string().nullable(),
    warnings: z.array(z.string()),
    alternativeSources: z.array(z.object({
      source: z.string(),
      url: z.string(),
      note: z.string(),
    })).optional(),
  }),
  identityCheck: verifyPdfCoreSchema.optional(),
  cleanedLinks: z.array(z.object({
    path: z.string(),
    target: z.string().optional(),
  })).optional(),
});

export const verifyPdfOutputSchema = verifyPdfCoreSchema.extend({
  traceId: z.string(),
});

export const exportOutputSchema = z.object({
  traceId: z.string(),
  format: z.enum(exportFormatValues),
  content: z.string(),
  outputPath: z.string().nullable(),
  inputCount: z.number().int().nonnegative(),
  outputCount: z.number().int().nonnegative(),
  warnings: z.array(z.object({
    recordIndex: z.number().int().nonnegative(),
    field: z.string(),
    reason: z.string(),
  })),
  citationKeys: z.array(z.object({
    recordIndex: z.number().int().nonnegative(),
    key: z.string(),
    baseKey: z.string(),
    renamed: z.boolean(),
  })).optional(),
});

const corpusEntrySchema = z.object({
  materialState: z.enum(["none", "reference", "managed", "brokenReference"]).optional(),
  gap: z.object({
    kind: z.enum(gapKinds), retryable: z.boolean(), retryAfter: z.string().nullable(),
    reason: z.string(), nextAction: z.string(),
    alternatives: z.array(z.object({ source: z.string(), url: z.string(), note: z.string() })),
  }).nullable().optional(),
  key: z.string(),
  group: z.string().nullable(),
  directory: z.string(),
  looseFile: z.string().optional(),
  pdfFile: z.string().optional(),
  name: z.string().nullable(),
  category: z.enum(literatureCorpusCategoryValues).nullable(),
  summary: z.string().nullable(),
  reading: z.object({
    depth: z.enum(readingDepths), decidedAt: z.string(),
    note: z.string().optional(), decidedInRun: z.string().optional(),
  }).optional(),
  attention: z.object({
    triage: z.enum(triageValues), corePending: z.boolean(), locatorMissing: z.boolean(),
    qaPending: z.boolean(), downloadGap: z.boolean(),
  }).optional(),
  provenance: z.object({
    surveyRound: z.number().int().positive().nullable(),
    discoveredVia: z.string().nullable(),
    discoveredFrom: z.string().nullable(),
    discoveredInRun: z.string().nullable(),
  }),
  keyInfo: z.object({
    venue: z.string().nullable(),
    year: z.number().int().nullable(),
    authors: z.array(z.string()),
    doi: z.string().nullable(),
    arxivId: z.string().nullable(),
    url: z.string().nullable(),
    keywords: z.array(z.string()),
    publicationType: z.string().nullable(),
    openAccessStatus: z.string().nullable(),
    sourcePlatforms: z.array(z.string()),
    related: z.array(z.string()),
  }),
  files: z.object({
    pdf: z.boolean(),
    record: z.boolean(),
    aiReport: z.boolean(),
    humanReport: z.boolean(),
  }),
  facts: z.object({
    pdfBytes: z.number().int().nonnegative().nullable(),
    sha256: z.string().nullable().optional(),
    identityStatus: z.string().nullable(),
    downloadStatus: z.string().nullable(),
    reviewCandidate: z.string().nullable().optional(),
    checkedAt: z.string().nullable(),
    missing: z.array(z.string()),
  }),
});

const reminderSchema = z.object({
  count: z.number().int().positive(),
  keys: z.array(z.string()).max(20),
  command: z.string(),
});

export const corpusOutputSchema = z.object({
  next: z.object({
    untriaged: reminderSchema.optional(),
    corePending: reminderSchema.optional(),
    qaPending: reminderSchema.optional(),
  }).optional(),
  traceId: z.string(),
  corpusRoot: z.string(),
  exists: z.boolean(),
  counts: z.object({
    entries: z.number().int().nonnegative(),
    withPdf: z.number().int().nonnegative(),
    withAiReport: z.number().int().nonnegative(),
    withHumanReport: z.number().int().nonnegative(),
    withoutRecord: z.number().int().nonnegative(),
  }),
  groups: z.array(z.object({ name: z.string(), entries: z.number().int().nonnegative() })),
  rounds: z.array(z.object({ round: z.number().int().positive(), entries: z.number().int().nonnegative() })),
  entries: z.array(corpusEntrySchema),
  issues: z.array(z.object({
    key: z.string(),
    kind: z.enum(["record_missing", "record_unreadable", "pdf_missing", "duplicate_key", "unknown_category", "directory_has_no_known_file"]),
    detail: z.string(),
  })),
});

export interface LiteratureToolDependencies {
  caller: PluginCallerIdentity;
  service: LiteratureService;
  traceSink: PluginTraceSink;
  mode?: PluginMode;
  resolveScope?: LiteratureScopeResolver;
}

export function literatureOperations(dependencies: LiteratureToolDependencies,
) {
  const commands = new Map<string,{title:string;description:string;schema:z.ZodType;output:z.ZodType;execute:(input:unknown)=>Promise<Record<string,unknown>>}>();
  function define<I extends z.ZodObject>(
    name:string, spec:{title:string;description:string;inputSchema:I;outputSchema:z.ZodType;annotations:Record<string,boolean>},
    run:(input:z.output<I>)=>Promise<ReturnType<typeof toolResult>|ReturnType<typeof toolError>>
  ){
      commands.set(name.slice(11),{title:spec.title,description:spec.description,schema:spec.inputSchema,output:spec.outputSchema,execute:async input=>{
        const parsed=spec.inputSchema.parse(input);
        const result=await run(parsed);
        if("isError" in result) throw Object.assign(new Error(result.failure.message),result.failure,{traceId:result.traceId});
        spec.outputSchema.parse(result.structuredContent);
        return result.structuredContent;
    }});
  }
  const { caller, service, traceSink } = dependencies;
  const mode: PluginMode = dependencies.mode ?? "embedded";
  const rootLabel = mode === "embedded" ? "<课题工作区>" : "<工作区>";

  // 1. 独立对称的文献经验与引导入口（双模完全一致）
  define(
    "literature_get_guidance",
    {
      title: "文献插件使用哲学与领域经验",
      description: "文献插件独立的四层经验入口：category=\"bootstrap\" 返回文献调研哲学、资产落盘规范、阅读分诊与精简经验目录（entryIndex）；按 entryId 或 category=\"literature_workflow\"（端到端调研/精读 Playbook）/ category=\"academic_search\"（学术检索总包、各学科顶会顶刊子包、精读落盘规范与出版平台观测）读取正文。同一会话内已读且有效时复用。启动指导的 cli.commands 列出当前身份的全部命令。首次使用或版本变化时按 cli.help 查阅配套目录，勿混用 PATH 同名程序。",
      inputSchema: z.object({
        category: z.string().trim().min(1).max(80).default("bootstrap").describe("bootstrap 读取入口哲学与完整目录；literature_workflow 读取文献调研与精读 Playbook；academic_search 读取学术检索与精读方法正文；all 读取全部启用条目"),
        entryId: z.string().trim().min(1).max(80).optional().describe("按稳定条目 ID 读取单篇经验正文（如 gent_lit_wf_survey、gent_lit_wf_deep_read、gent_lit_master_guide、gent_lit_corpus_practice、gent_lit_dir_cs）"),
        taskType: z.string().trim().min(1).max(80).optional().describe("按任务类型筛选（literature_survey / academic_search / paper_reading / domain_briefing）"),
        stage: z.string().trim().min(1).max(80).optional().describe("按阶段筛选（planning / discovery / full_text / synthesis）"),
        artifactType: z.string().trim().min(1).max(80).optional().describe("按产物类型筛选（markdown / pdf / jsonl）"),
      }),
      outputSchema: literatureGuidanceOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new LocalTraceRecorder(traceSink, "literature_get_guidance", caller, input);
      try {
        const result = await service.getGuidance(caller, {
          category: input.category,
          ...(input.entryId === undefined ? {} : { entryId: input.entryId }),
          ...(input.taskType === undefined ? {} : { taskType: input.taskType }),
          ...(input.stage === undefined ? {} : { stage: input.stage }),
          ...(input.artifactType === undefined ? {} : { artifactType: input.artifactType }),
        }, trace, mode);
        await safelyWriteTrace(() => trace.success({ mode: result.mode, entries: result.entryIndex.length }));
        return toolResult(result, trace.traceId);
      } catch (error) {
        const normalized = normalizePluginError(error);
        await safelyWriteTrace(() => trace.failure(normalized));
        return toolError(normalized, trace.traceId);
      }
    },
  );

  // 2. 语料只读扫描（嵌入模式接收 topicId；独立模式隐藏 topicId、支持默认工作区或 workspaceRoot）
  const corpusInputSchema = mode === "embedded"
    ? z.object({
      topicId: z.string().trim().min(1).describe("课题 ID"),
      group: z.string().trim().min(1).max(2048).optional().describe("按相对目录筛选，包含子组（如 系统/内存）"),
      round: z.number().int().min(1).max(999).optional().describe("仅筛选某个调研轮次（对应 record.json 中的 surveyRound，如 1、2）"),
      computeHashes: z.boolean().default(false).describe("是否计算正文 sha256；默认关闭，避免每次列表都全量读盘"),
    })
    : z.object({
      workspaceRoot: z.string().trim().min(1).max(2048).optional().describe("可选工作区绝对路径（必须在 allowedRoots 内）；省略时默认扫描文献插件当前激活工作区"),
      group: z.string().trim().min(1).max(2048).optional().describe("按相对目录筛选，包含子组（如 系统/内存）"),
      round: z.number().int().min(1).max(999).optional().describe("仅筛选某个调研轮次（对应 record.json 中的 surveyRound，如 1、2）"),
      computeHashes: z.boolean().default(false).describe("是否计算正文 sha256；默认关闭，避免每次列表都全量读盘"),
    });

  define(
    "literature_corpus",
    {
      title: mode === "embedded" ? "课题文献库只读扫描" : "文献库只读扫描",
      description: `只读扫描 ${rootLabel}/literature/papers/**：递归识别分组和散放 PDF（looseFile，精读前用 library prepare 整理），已建档论文使用以 key 命名的目录，正文、record.json、AI 精读报告（report-ai.md）与人工报告（report-human.md）同处一处。返回条目（名称、类别、关键信息、简介、调研轮次溯源）与缺失事实（无 record、无正文、无报告、身份状态、重复 key）。不写索引、不缓存、不判断该不该读；内容来自 record.json，事实来自磁盘。`,
      inputSchema: corpusInputSchema,
      outputSchema: corpusOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input: Record<string, unknown>) => {
      const trace = new LocalTraceRecorder(traceSink, "literature_corpus", caller, input);
      try {
        const topicId = typeof input.topicId === "string" ? input.topicId : undefined;
        const workspaceRoot = typeof input.workspaceRoot === "string" ? input.workspaceRoot : undefined;
        const group = typeof input.group === "string" ? input.group : undefined;
        const round = typeof input.round === "number" ? input.round : undefined;
        const computeHashes = typeof input.computeHashes === "boolean" ? input.computeHashes : false;
        const scan = await service.corpus(caller, {
          ...(topicId === undefined ? {} : { topicId }),
          ...(workspaceRoot === undefined ? {} : { workspaceRoot }),
          ...(group === undefined ? {} : { group }),
          ...(round === undefined ? {} : { round }),
          computeHashes,
        }, trace, dependencies.resolveScope);
        await safelyWriteTrace(() => trace.success({ entries: scan.counts.entries, issues: scan.issues.length }));
        return toolResult(scan, trace.traceId);
      } catch (error) {
        const normalized = normalizePluginError(error);
        await safelyWriteTrace(() => trace.failure(normalized));
        return toolError(normalized, trace.traceId);
      }
    },
  );

  // 3. 单源文献关键词检索
  define(
    "literature_search",
    {
      title: "单源文献关键词检索",
      description: "无状态单源关键词检索：固化 PubMed（esearch+efetch）、arXiv（>=3秒节流）、Crossref（polite mailto）、OpenAlex（区分突发与预算耗尽429）与 Semantic Scholar 的协议与限流纪律，返回原始记录与 sourceOutcome。不跨源合并、不去重、不排序、不把故障当零结果。",
      inputSchema: z.object({
        source: z.enum(literatureSourceValues).describe("检索来源平台"),
        query: z.string().trim().min(1).max(2000).describe("查询串（可使用该来源支持的字段限定语法）"),
        limit: z.number().int().min(1).max(100).default(20).describe("单次返回条数上限"),
        offset: z.number().int().min(0).max(10_000).default(0).describe("分页偏移"),
        dateFrom: z.number().int().min(1800).max(2100).optional().describe("起始年份（含）"),
        dateTo: z.number().int().min(1800).max(2100).optional().describe("截止年份（含）"),
        timeoutMs: z.number().int().min(1000).max(120_000).default(20_000).describe("单次请求超时毫秒数"),
        maxRetries: z.number().int().min(0).max(4).default(2).describe("临时错误最大重试次数"),
        mailto: z.string().trim().min(3).max(200).optional().describe("Crossref/OpenAlex polite pool 联系邮箱"),
        compact: z.boolean().default(true).describe("默认 true：裁剪 Crossref reference / OpenAlex referenced_works 等大数组以节省上下文"),
        includeReferences: z.boolean().optional().describe("显式返回完整参考文献数组（默认 false）"),
      }),
      outputSchema: searchOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async input => {
      const trace = new LocalTraceRecorder(traceSink, "literature_search", caller, input);
      try {
        const result = await service.search(caller, {
          source: input.source,
          query: input.query,
          limit: input.limit,
          offset: input.offset,
          ...(input.dateFrom === undefined ? {} : { dateFrom: input.dateFrom }),
          ...(input.dateTo === undefined ? {} : { dateTo: input.dateTo }),
          timeoutMs: input.timeoutMs,
          maxRetries: input.maxRetries,
          ...(input.mailto === undefined ? {} : { mailto: input.mailto }),
          compact: input.compact,
          ...(input.includeReferences === undefined ? {} : { includeReferences: input.includeReferences }),
        }, trace);
        await safelyWriteTrace(() => trace.success(result.sourceOutcome));
        return toolResult(result, trace.traceId);
      } catch (error) {
        const normalized = normalizePluginError(error);
        await safelyWriteTrace(() => trace.failure(normalized));
        return toolError(normalized, trace.traceId);
      }
    },
  );

  // 4. 前后向引文链条与多锚点共引
  const citationSeedInputSchema = z.object({
    key: z.string().trim().min(1).max(200).optional().describe("可选锚点标签或语料 key（如 BloomTree / doi-10.1145-...）"),
    title: z.string().trim().min(1).max(1000).optional().describe("可选锚点标题（用于自引用剔除与展示标签）"),
    doi: z.string().trim().min(1).max(500).optional().describe("种子论文 DOI 或 DOI 链接"),
    arxivId: z.string().trim().min(1).max(120).optional().describe("种子论文 arXiv ID 或链接"),
    pdfPath: z.string().trim().min(1).max(2048).optional().describe("可选已下载本地 PDF 路径（在 allowedRoots 内）；外部源限流或无 DOI 时用于确定性解析 References 节"),
  });

  define(
    "literature_citations",
    {
      title: "前后向引文链条查找与多锚点共引聚合",
      description: "无状态引文图扩展工具：支持单篇便捷入参或批量 seeds[]（最多 20 篇高契合锚点），查询后向参考文献（Crossref / Semantic Scholar / OpenAlex / 本地 PDF References 节兜底）与前向施引文献（Semantic Scholar / OpenAlex / OpenCitations），输出各源诚实 sourceOutcomes 与跨锚点去重后的 coCitations 共引榜单。绝不把 429/超时伪装成零引文，也不替 AI 做纳入裁决。",
      inputSchema: z.object({
        direction: z.enum(citationDirectionValues).default("both").describe("查询方向：both（前后向均查）| references（仅后向参考文献）| citations（仅前向施引文献）"),
        seeds: z.array(citationSeedInputSchema).min(1).max(20).optional().describe("批量锚点数组（1-20 篇）；每项至少提供 doi / arxivId / pdfPath 之一"),
        key: z.string().trim().min(1).max(200).optional().describe("单锚点便捷参数：锚点标签或语料 key"),
        title: z.string().trim().min(1).max(1000).optional().describe("单锚点便捷参数：锚点标题"),
        doi: z.string().trim().min(1).max(500).optional().describe("单锚点便捷参数：DOI 或 DOI 链接"),
        arxivId: z.string().trim().min(1).max(120).optional().describe("单锚点便捷参数：arXiv ID 或链接"),
        pdfPath: z.string().trim().min(1).max(2048).optional().describe("单锚点便捷参数：本地 PDF 路径（必须在 allowedRoots 内）"),
        sources: z.array(z.enum(citationSourceValues)).min(1).max(5).optional().describe("可选指定使用的来源子集与顺序；默认后向 crossref→semanticscholar→openalex→pdf，前向 semanticscholar→openalex→opencitations"),
        limitPerSeed: z.number().int().min(1).max(200).default(50).describe("每个种子每个方向最多返回的去重引文数"),
        timeoutMs: z.number().int().min(1000).max(120_000).default(20_000).describe("单次外部请求超时毫秒数"),
        maxRetries: z.number().int().min(0).max(4).default(1).describe("临时错误最大重试次数"),
        mailto: z.string().trim().min(3).max(200).optional().describe("Crossref/OpenAlex polite pool 联系邮箱"),
      }),
      outputSchema: citationsOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async input => {
      const trace = new LocalTraceRecorder(traceSink, "literature_citations", caller, {
        direction: input.direction,
        seedCount: input.seeds?.length ?? ((input.doi || input.arxivId || input.pdfPath) ? 1 : 0),
        sources: input.sources,
      });
      try {
        const seeds = input.seeds && input.seeds.length > 0
          ? input.seeds.map(seed => ({
            ...(seed.key === undefined ? {} : { key: seed.key }),
            ...(seed.title === undefined ? {} : { title: seed.title }),
            ...(seed.doi === undefined ? {} : { doi: seed.doi }),
            ...(seed.arxivId === undefined ? {} : { arxivId: seed.arxivId }),
            ...(seed.pdfPath === undefined ? {} : { pdfPath: seed.pdfPath }),
          }))
          : (input.doi || input.arxivId || input.pdfPath)
            ? [{
              ...(input.key === undefined ? {} : { key: input.key }),
              ...(input.title === undefined ? {} : { title: input.title }),
              ...(input.doi === undefined ? {} : { doi: input.doi }),
              ...(input.arxivId === undefined ? {} : { arxivId: input.arxivId }),
              ...(input.pdfPath === undefined ? {} : { pdfPath: input.pdfPath }),
            }]
            : [];
        const result = await service.citations(caller, {
          seeds,
          direction: input.direction,
          ...(input.sources === undefined ? {} : { sources: input.sources }),
          limitPerSeed: input.limitPerSeed,
          timeoutMs: input.timeoutMs,
          maxRetries: input.maxRetries,
          ...(input.mailto === undefined ? {} : { mailto: input.mailto }),
        }, trace);
        await safelyWriteTrace(() => trace.success(result.summary));
        return toolResult(result, trace.traceId);
      } catch (error) {
        const normalized = normalizePluginError(error);
        await safelyWriteTrace(() => trace.failure(normalized));
        return toolError(normalized, trace.traceId);
      }
    },
  );

  // 5. 权威标识解析与取证
  define(
    "literature_resolve",
    {
      title: "权威标识解析与取证报告",
      description: "无状态标识解析：规范化 DOI/arXiv/PMID，执行 doi.org/doiRA 注册机构分诊、Handle 存在性与 CSL 内容协商，或精确/截断主标题+首位作者姓氏核验。不裁决论文存不存在，只如实报告 resolved / probable / unresolvable / unavailable 及取证依据；默认裁剪 candidates.raw 节省上下文。",
      inputSchema: z.object({
        doi: z.string().trim().min(1).max(500).optional().describe("DOI 或 DOI 链接"),
        pmid: z.string().trim().min(1).max(100).optional().describe("PubMed PMID 或链接"),
        arxivId: z.string().trim().min(1).max(120).optional().describe("arXiv ID 或链接"),
        title: z.string().trim().min(1).max(1000).optional().describe("论文完整标题（支持精确核验与截断/副标题容错）"),
        firstAuthor: z.string().trim().min(1).max(200).optional().describe("首位作者姓名（配合标题做姓氏核验）"),
        year: z.number().int().min(1800).max(2100).optional().describe("可选发表年份"),
        timeoutMs: z.number().int().min(1000).max(60_000).default(15_000).describe("单次请求超时毫秒数"),
        mailto: z.string().trim().min(3).max(200).optional().describe("polite pool 联系邮箱"),
        includeRaw: z.boolean().default(false).describe("是否附带原始候选 raw 对象（默认 false 裁剪以控制返回体积）"),
      }),
      outputSchema: resolveOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async input => {
      const trace = new LocalTraceRecorder(traceSink, "literature_resolve", caller, input);
      try {
        const result = await service.resolve(caller, {
          ...(input.doi === undefined ? {} : { doi: input.doi }),
          ...(input.pmid === undefined ? {} : { pmid: input.pmid }),
          ...(input.arxivId === undefined ? {} : { arxivId: input.arxivId }),
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.firstAuthor === undefined ? {} : { firstAuthor: input.firstAuthor }),
          ...(input.year === undefined ? {} : { year: input.year }),
          timeoutMs: input.timeoutMs,
          ...(input.mailto === undefined ? {} : { mailto: input.mailto }),
          includeRaw: input.includeRaw,
        }, trace);
        await safelyWriteTrace(() => trace.success({ outcome: result.outcome, registrationAgency: result.registrationAgency }));
        return toolResult(result, trace.traceId);
      } catch (error) {
        const normalized = normalizePluginError(error);
        await safelyWriteTrace(() => trace.failure(normalized));
        return toolError(normalized, trace.traceId);
      }
    },
  );

  // 6. 原始记录规范化
  define(
    "literature_normalize",
    {
      title: "文献原始响应规范化",
      description: "将不同来源（Crossref / PubMed / arXiv / OpenAlex / Semantic Scholar / generic）的原始文献响应映射为统一 canonical record，并为每个填充字段附带 field_sources 溯源、缺失字段记录原因；不补造字段、不合并冲突值。",
      inputSchema: z.object({
        items: z.array(z.object({
          source: z.enum(normalizeSourceValues),
          sourceUrl: z.string().trim().min(1).max(2000).optional(),
          checkedAt: z.string().trim().min(1).max(64).optional(),
          evidenceType: z.enum(evidenceTypeValues).optional(),
          record: anyRecordSchema,
          downloadEvidence: z.object({
            errorMessage: z.string().nullable().optional(),
            errorCategory: z.enum(errorCategoryValues).nullable().optional(),
            failureKind: z.enum(downloadFailureKindValues).nullable().optional(),
            retryAfter: z.string().nullable().optional(),
            fullTextStatus: z.string().nullable().optional(),
            paperIdentityStatus: z.enum(paperIdentityStatusValues).nullable().optional(),
            localPdfPath: z.string().trim().min(1).max(2048).optional(),
            downloadStatus: z.string().trim().min(1).max(64).optional(),
            requestedUrl: z.string().trim().min(1).max(2000).optional(),
            finalUrl: z.string().trim().min(1).max(2000).nullable().optional(),
            httpStatus: z.number().int().nullable().optional(),
            contentType: z.string().trim().max(200).nullable().optional(),
            bytes: z.number().int().nonnegative().nullable().optional(),
            sha256: z.string().trim().max(128).nullable().optional(),
            pdfVerificationStatus: z.string().trim().max(64).optional(),
            engine: z.string().trim().max(32).optional(),
            checkedAt: z.string().trim().min(1).max(64).optional(),
          }).optional().describe("可选：附带 literature_download 回执，自动写入下载字段及 field_sources 溯源"),
          verifyEvidence: z.object({
            outcome: z.string().trim().min(1).max(64).optional(),
            statusDetail: z.string().trim().max(64).optional(),
            pdfPath: z.string().trim().min(1).max(2048).optional(),
            matchedFields: z.array(z.string()).optional(),
            checkedAt: z.string().trim().min(1).max(64).optional(),
            sourceUrl: z.string().trim().min(1).max(2000).optional(),
            note: z.string().trim().max(1000).optional(),
          }).optional().describe("可选：附带 literature_verify_pdf 回执，自动写入 paper_identity_status 及 pdf_text 溯源"),
        })).min(1).max(500).describe("待规范化的原始记录数组"),
      }),
      outputSchema: normalizeOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new LocalTraceRecorder(traceSink, "literature_normalize", caller, { count: input.items.length });
      try {
        const result = service.normalize(
          caller,
          input.items.map(item => ({
            source: item.source,
            ...(item.sourceUrl === undefined ? {} : { sourceUrl: item.sourceUrl }),
            ...(item.checkedAt === undefined ? {} : { checkedAt: item.checkedAt }),
            ...(item.evidenceType === undefined ? {} : { evidenceType: item.evidenceType }),
            record: item.record,
            ...(item.downloadEvidence === undefined ? {} : { downloadEvidence: item.downloadEvidence }),
            ...(item.verifyEvidence === undefined ? {} : { verifyEvidence: item.verifyEvidence }),
          })),
          trace,
        );
        await safelyWriteTrace(() => trace.success({ count: result.records.length, warnings: result.warnings.length }));
        return toolResult(result, trace.traceId);
      } catch (error) {
        const normalized = normalizePluginError(error);
        await safelyWriteTrace(() => trace.failure(normalized));
        return toolError(normalized, trace.traceId);
      }
    },
  );

  // 7. 只读校验与保守去重
  define(
    "literature_audit",
    {
      title: "文献记录只读校验与保守去重",
      description: "只读审计工具：operation=validate 输出稳定错误码与来源缺失 warning（不补造、不修改输入）；operation=dedupe 以规范化 DOI/arXiv/PMID 分组并仅把同标题列为 possible_duplicates 候选，auto_merged 恒为 0，绝不静默合并或改写输入。",
      inputSchema: z.object({
        operation: z.enum(["validate", "dedupe"]).describe("validate 校验记录结构与来源；dedupe 保守去重出报告"),
        records: z.array(anyRecordSchema).max(2000).describe("canonical record 数组"),
      }),
      outputSchema: auditOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new LocalTraceRecorder(traceSink, "literature_audit", caller, {
        operation: input.operation,
        count: input.records.length,
      });
      try {
        const result = service.audit(caller, input, trace);
        await safelyWriteTrace(() => trace.success(result.summary));
        return toolResult(result, trace.traceId);
      } catch (error) {
        const normalized = normalizePluginError(error);
        await safelyWriteTrace(() => trace.failure(normalized));
        return toolError(normalized, trace.traceId);
      }
    },
  );

  // 8. 单篇 PDF 下载（路径描述按 mode 切换）
  define(
    "literature_download",
    {
      title: "单篇论文 PDF 下载",
      description: "给入具体论文文章页、DOI 链接或 PDF 链接下载正文 PDF：内置 8 级链接优先级打分、补充材料排除、%PDF-/%%EOF 完整性校验、排他写入不覆盖、验证页识别与不误判护栏，分离 VerificationRequired 与 DownloadError，并在失败/验证拦截时给出合法 OA 替代线索；未传 expect 时 paperIdentityStatus 固定为 unverified，传入 expect 时自动执行落地页预检与下载后身份核验，硬冲突丢弃，依据不足仅保留待复核候选。",
      inputSchema: z.object({
        url: z.string().trim().min(1).max(2000).describe("具体文章详情页、DOI 链接或 PDF 链接"),
        outputPath: z.string().trim().min(1).max(2048).describe(`PDF 保存路径（必须在调用方 allowedRoots 内，绝不覆盖已有文件）；必须显式给定，系统不代为推断。长期保留的论文请写到 ${rootLabel}/literature/papers/[<group>/]<key>/paper.pdf`),
        engine: z.enum(["auto", "browser", "http"]).default("auto").describe("下载引擎：auto 优先无头浏览器、不可用时回退纯 HTTP"),
        maxCandidates: z.number().int().min(1).max(20).default(10).describe("最多尝试的候选链接数"),
        timeoutSeconds: z.number().int().min(5).max(300).default(120).describe("总时间预算（秒）"),
        ephemeralProfile: z.boolean().default(false).describe("使用一次性临时浏览器 profile 并在结束时按不跟随联接规则清理"),
        cleanupProfile: z.boolean().default(false).describe("本次完成后清理所用的浏览器 profile 目录"),
        useSystemProxy: z.boolean().default(false).describe("可选：是否使用系统/环境变量代理（默认 false 直连底层网络以兼容校园网 IP；校外需经代理时设为 true）"),
        expect: z.object({
          doi: z.string().trim().min(1).max(500).optional(),
          arxivId: z.string().trim().min(1).max(120).optional(),
          title: z.string().trim().min(1).max(1000).optional(),
          firstAuthor: z.string().trim().min(1).max(200).optional(),
        }).optional().describe("可选：目标论文期望标识；传入后自动执行落地页预检与下载后 PDF 身份核验并附带 identityCheck"),
        quarantineOnMismatch: z.boolean().default(false).describe("兼容旧调用，硬冲突始终清理"),
      }),
      outputSchema: downloadOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async input => {
      const trace = new LocalTraceRecorder(traceSink, "literature_download", caller, input);
      try {
        const result = await service.download(caller, {
          url: input.url,
          outputPath: input.outputPath,
          engine: input.engine,
          maxCandidates: input.maxCandidates,
          timeoutSeconds: input.timeoutSeconds,
          ephemeralProfile: input.ephemeralProfile,
          cleanupProfile: input.cleanupProfile,
          useSystemProxy: input.useSystemProxy,
          ...(input.expect === undefined ? {} : {
            expect: {
              ...(input.expect.doi === undefined ? {} : { doi: input.expect.doi }),
              ...(input.expect.arxivId === undefined ? {} : { arxivId: input.expect.arxivId }),
              ...(input.expect.title === undefined ? {} : { title: input.expect.title }),
              ...(input.expect.firstAuthor === undefined ? {} : { firstAuthor: input.expect.firstAuthor }),
            },
          }),
          quarantineOnMismatch: input.quarantineOnMismatch,
        }, trace);
        await safelyWriteTrace(() => trace.success(result.manifest));
        return toolResult(result, trace.traceId);
      } catch (error) {
        const normalized = normalizePluginError(error);
        await safelyWriteTrace(() => trace.failure(normalized));
        return toolError(normalized, trace.traceId);
      }
    },
  );

  // 9. PDF 身份核验
  define(
    "literature_verify_pdf",
    {
      title: "PDF 论文身份核验",
      description: "核验已下载 PDF 文件是否为期望的目标论文（身份核验，非内容对错评审）：从 PDF 首页/正文与元数据提取标题、作者、DOI、arXiv ID 并比对，输出 verified / contradicted / unconfirmed 及页码与文本证据片段。",
      inputSchema: z.object({
        pdfPath: z.string().trim().min(1).max(2048).describe("本地 PDF 文件路径（必须在 allowedRoots 内）"),
        expect: z.object({
          doi: z.string().trim().min(1).max(500).optional(),
          arxivId: z.string().trim().min(1).max(120).optional(),
          title: z.string().trim().min(1).max(1000).optional(),
          firstAuthor: z.string().trim().min(1).max(200).optional(),
        }).refine(
          val => Boolean(val.doi || val.arxivId || val.title || val.firstAuthor),
          { message: "expect must specify at least one of doi, arxivId, title, or firstAuthor" },
        ).describe("期望核对的论文标识字段"),
      }),
      outputSchema: verifyPdfOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new LocalTraceRecorder(traceSink, "literature_verify_pdf", caller, input);
      try {
        const result = await service.verifyPdf(caller, {
          pdfPath: input.pdfPath,
          expect: {
            ...(input.expect.doi === undefined ? {} : { doi: input.expect.doi }),
            ...(input.expect.arxivId === undefined ? {} : { arxivId: input.expect.arxivId }),
            ...(input.expect.title === undefined ? {} : { title: input.expect.title }),
            ...(input.expect.firstAuthor === undefined ? {} : { firstAuthor: input.expect.firstAuthor }),
          },
        }, trace);
        await safelyWriteTrace(() => trace.success({ outcome: result.outcome, matchedFields: result.matchedFields }));
        return toolResult(result, trace.traceId);
      } catch (error) {
        const normalized = normalizePluginError(error);
        await safelyWriteTrace(() => trace.failure(normalized));
        return toolError(normalized, trace.traceId);
      }
    },
  );

  // 10. 标准引用文件导出
  define(
    "literature_export",
    {
      title: "标准引用文件导出",
      description: "将 canonical record 集合导出为 BibTeX / RIS / NBIB / ENW 标准引用格式，自动拆分作者、去冲突生成 citation key，并强制核对输入输出条数一致；可选排他写入文件而不覆盖已有文件，不改写输入记录。",
      inputSchema: z.object({
        records: z.array(anyRecordSchema).max(2000).describe("待导出的 canonical record 数组"),
        format: z.enum(exportFormatValues).describe("目标引用格式：bibtex | ris | nbib | enw"),
        outputPath: z.string().trim().min(1).max(2048).optional().describe("可选导出文件路径（绝不覆盖已有文件）"),
        authorNamePolicy: z.enum(exportAuthorNamePolicyValues).default("auto").describe("姓名拆分策略：auto（自动识别中文/东亚常见姓前名后，其余按西方名+姓）| western | eastern"),
        preferJournalForCcr: z.boolean().default(false).describe("将 ACM SIGCOMM Computer Communication Review 导出为期刊条目（@article / JOUR）"),
        includeFields: z.array(z.enum(exportIncludeFieldValues)).optional().describe("可选控制附带字段（abstract / keywords / file 本地 PDF 路径）"),
      }),
      outputSchema: exportOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new LocalTraceRecorder(traceSink, "literature_export", caller, {
        format: input.format,
        count: input.records.length,
        outputPath: input.outputPath,
      });
      try {
        const result = await service.exportRecords(caller, {
          records: input.records,
          format: input.format,
          ...(input.outputPath === undefined ? {} : { outputPath: input.outputPath }),
          authorNamePolicy: input.authorNamePolicy,
          preferJournalForCcr: input.preferJournalForCcr,
          ...(input.includeFields === undefined ? {} : { includeFields: input.includeFields }),
        }, trace);
        await safelyWriteTrace(() => trace.success({
          format: result.format,
          inputCount: result.inputCount,
          outputCount: result.outputCount,
          outputPath: result.outputPath,
        }));
        return toolResult(result, trace.traceId);
      } catch (error) {
        const normalized = normalizePluginError(error);
        await safelyWriteTrace(() => trace.failure(normalized));
        return toolError(normalized, trace.traceId);
      }
    },
  );
  return commands;
}
