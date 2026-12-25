import type { ErrorCategory } from "./literature-gap.js";
export const literatureSourceValues = [
  "pubmed",
  "arxiv",
  "crossref",
  "openalex",
  "semanticscholar",
] as const;
export type LiteratureSource = (typeof literatureSourceValues)[number];

export const normalizeSourceValues = [
  ...literatureSourceValues,
  "generic",
] as const;
export type NormalizeSource = (typeof normalizeSourceValues)[number];

export const evidenceTypeValues = [
  "source_metadata",
  "page_text",
  "pdf_text",
  "download_response",
  "inference",
] as const;
export type EvidenceType = (typeof evidenceTypeValues)[number];

export const searchOutcomeStatusValues = [
  "succeeded",
  "empty",
  "rate_limited",
  "timeout",
  "unavailable",
] as const;
export type SearchOutcomeStatus = (typeof searchOutcomeStatusValues)[number];

export const resolveOutcomeValues = [
  "resolved",
  "probable",
  "unresolvable",
  "unavailable",
] as const;
export type ResolveOutcome = (typeof resolveOutcomeValues)[number];

export const downloadFailureKindValues = [
  "VerificationRequired",
  "DownloadError",
] as const;
export type DownloadFailureKind = (typeof downloadFailureKindValues)[number];

export const verifyPdfOutcomeValues = [
  "verified",
  "contradicted",
  "unconfirmed",
] as const;
export type VerifyPdfOutcome = (typeof verifyPdfOutcomeValues)[number];

export const verifyPdfStatusDetailValues = [
  "verified_all",
  "verified_by_doi",
  "verified_by_arxiv_id",
  "verified_by_title_and_author",
  "unconfirmed",
  "contradicted",
  "ocr_required",
  "invalid_pdf",
  "mismatch",
] as const;
export type VerifyPdfStatusDetail = (typeof verifyPdfStatusDetailValues)[number];

export const paperIdentityStatusValues = [
  "unverified",
  "verified",
  "contradicted",
  "unconfirmed",
  "mismatch",
  "unreadable",
] as const;
export type PaperIdentityStatus = (typeof paperIdentityStatusValues)[number];

export const exportAuthorNamePolicyValues = [
  "auto",
  "western",
  "eastern",
] as const;
export type ExportAuthorNamePolicy = (typeof exportAuthorNamePolicyValues)[number];

export const exportIncludeFieldValues = [
  "abstract",
  "keywords",
  "file",
] as const;
export type ExportIncludeField = (typeof exportIncludeFieldValues)[number];

export const exportFormatValues = [
  "bibtex",
  "ris",
  "nbib",
  "enw",
] as const;
export type ExportFormat = (typeof exportFormatValues)[number];

export const citationDirectionValues = [
  "both",
  "references",
  "citations",
] as const;
export type CitationDirection = (typeof citationDirectionValues)[number];

export const citationSourceValues = [
  "crossref",
  "semanticscholar",
  "openalex",
  "opencitations",
  "pdf",
] as const;
export type CitationSource = (typeof citationSourceValues)[number];

export interface CitationSeedInput {
  key?: string;
  title?: string;
  doi?: string;
  arxivId?: string;
  pdfPath?: string;
}

export interface CitationEntry {
  direction: "reference" | "citation";
  source: CitationSource;
  title: string | null;
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  arxivId: string | null;
  url: string | null;
  citationCount: number | null;
  unstructured: string | null;
  isInfluential: boolean | null;
}

export interface CitationSourceOutcome {
  direction: "references" | "citations";
  source: CitationSource;
  endpoint: string;
  httpStatus: number | null;
  returned: number;
  outcome: SearchOutcomeStatus;
  retryCount: number;
  retryAfter: string | null;
  errorCategory: ErrorCategory | null;
  note: string | null;
  recoverableToday?: boolean;
}

export interface CitationSeedResult {
  seedIndex: number;
  seedLabel: string;
  normalizedIdentifiers: {
    doi: string | null;
    arxivId: string | null;
    arxivBaseId: string | null;
    pdfPath: string | null;
  };
  sourceOutcomes: CitationSourceOutcome[];
  references: CitationEntry[];
  citations: CitationEntry[];
  counts: {
    references: number;
    citations: number;
  };
}

export interface CoCitationLink {
  seedLabel: string;
  direction: "reference" | "citation";
}

export interface CoCitationEntry {
  canonicalKey: string;
  title: string | null;
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  arxivId: string | null;
  url: string | null;
  citationCount: number | null;
  unstructured: string | null;
  seedCount: number;
  referenceSeedCount: number;
  citationSeedCount: number;
  linkedSeeds: CoCitationLink[];
  sources: CitationSource[];
}

export interface LiteratureCitationsResult {
  direction: CitationDirection;
  seedCount: number;
  seedResults: CitationSeedResult[];
  coCitations: CoCitationEntry[];
  summary: {
    totalReferences: number;
    totalCitations: number;
    uniqueCandidates: number;
    multiSeedCandidates: number;
    skippedSelfLinks: number;
    failedSourceChecks: number;
  };
}

export interface FieldSource {
  platform: string;
  source_url: string;
  checked_at: string;
  evidence_type: EvidenceType;
  note?: string | null;
}

export interface CitationCountSource {
  platform: string;
  count: number;
  checked_at: string;
  source_url: string;
}

export interface CanonicalLiteratureRecord {
  title: string | null;
  authors: string[] | null;
  year: number | null;
  source_platforms: string[];
  fetched_at: string;
  publication_date?: string | null;
  publication_type?: string | null;
  venue?: string | null;
  volume?: string | null;
  issue?: string | null;
  pages?: string | null;
  doi?: string | null;
  arxiv_id?: string | null;
  arxiv_base_id?: string | null;
  pubmed_id?: string | null;
  pmcid?: string | null;
  issn?: string | null;
  isbn?: string | null;
  cnki_url?: string | null;
  url?: string | null;
  abstract?: string | null;
  study_type?: string | null;
  population?: string | null;
  sample_size?: number | null;
  open_access_status?: string | null;
  license?: string | null;
  full_text_status?: string | null;
  pdf_url?: string | null;
  local_pdf_path?: string | null;
  download_status?: string | null;
  download_error?: string | null;
  download_error_code?: string | null;
  download_source?: string | null;
  final_url?: string | null;
  content_type?: string | null;
  checked_at?: string | null;
  sha256?: string | null;
  retry_after?: string | null;
  byte_length?: number | null;
  http_status?: number | null;
  pdf_verification_status?: string | null;
  paper_identity_status?: string | null;
  data_availability?: string | null;
  code_url?: string | null;
  bibtex?: string | null;
  orcid?: string[] | null;
  keywords?: string[] | null;
  mesh_terms?: string[] | null;
  jel_codes?: string[] | null;
  msc_codes?: string[] | null;
  acm_ccs?: string[] | null;
  citation_count?: number | null;
  citation_counts?: CitationCountSource[] | null;
  download_count?: number | null;
  field_sources?: Record<string, FieldSource[]> | null;
  missing_fields?: Record<string, string> | null;
  linkedRuns?: Array<{ runId: string; note?: string; linkedAt?: string }>;
  readingHistory?: Array<{ depth: string; decidedAt: string; note?: string; decidedInRun?: string }>;
  [key: string]: unknown;
}

export interface SourceOutcome {
  source: LiteratureSource;
  endpoint: string;
  startedAt: string;
  finishedAt: string;
  httpStatus: number | null;
  requested: number;
  returned: number;
  totalHits: number | null;
  outcome: SearchOutcomeStatus;
  retryCount: number;
  retryAfter: string | null;
  errorCategory: ErrorCategory | null;
  note: string | null;
  recoverableToday?: boolean;
  recommendedFallbackSources?: LiteratureSource[];
  coverageHint?: string | null;
}

export interface SearchLiteratureResult {
  sourceOutcome: SourceOutcome;
  records: Record<string, unknown>[];
}

export interface ResolveCheckedSource {
  source: string;
  endpoint: string;
  httpStatus: number | null;
  status: "matched" | "miss" | "unavailable";
  note?: string;
}

export interface ResolveCandidate {
  source: string;
  title: string | null;
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  arxivId: string | null;
  pmid: string | null;
  url: string | null;
  raw?: Record<string, unknown>;
}

export interface ResolveLiteratureResult {
  outcome: ResolveOutcome;
  normalizedIdentifiers: {
    doi: string | null;
    arxivId: string | null;
    arxivBaseId: string | null;
    pmid: string | null;
  };
  registrationAgency: string | null;
  handleExists: boolean | null;
  cslTitle: string | null;
  matchBasis: string | null;
  checkedSources: ResolveCheckedSource[];
  candidates: ResolveCandidate[];
  note: string;
}

export interface AuditDiagnostic {
  code: string;
  field: string;
  message: string;
  severity?: "error" | "warning" | "high_risk";
}

export interface AuditWarningSummaryItem {
  code: string;
  field: string;
  count: number;
  recordIndices: number[];
  severity: "warning" | "high_risk";
  hint?: string;
}

export interface ValidateRecordReport {
  index: number;
  valid: boolean;
  errors: AuditDiagnostic[];
  warnings: AuditDiagnostic[];
}

export interface ValidateRecordsReport {
  operation: "validate";
  valid: boolean;
  exitCode: 0 | 1;
  records: ValidateRecordReport[];
  warningSummary: AuditWarningSummaryItem[];
  highRiskWarnings: Array<AuditDiagnostic & { index: number }>;
  summary: {
    total_records: number;
    valid_records: number;
    invalid_records: number;
    errors: number;
    warnings: number;
    high_risk_warnings: number;
  };
}

export interface DedupeIdentifierMatch {
  identifier: "doi" | "arxiv_id" | "pubmed_id";
  value: string;
  source_indices: number[];
}

export interface DedupeArxivVersion {
  source_index: number;
  arxiv_id: string;
  version: string;
}

export interface DedupeConflictValue {
  value: unknown;
  source_indices: number[];
}

export interface DedupeFieldConflict {
  group_index: number;
  field: string;
  kept_value: unknown;
  values: DedupeConflictValue[];
  source_indices: number[];
}

export interface DedupeGroup {
  group_index: number;
  key: string;
  relation: "same_doi" | "same_arxiv" | "same_pmid" | "multi_identifier";
  source_indices: number[];
  matched_by: DedupeIdentifierMatch[];
  arxiv_versions: DedupeArxivVersion[];
  conflicts: DedupeFieldConflict[];
  merged_preview: Record<string, unknown>;
}

export interface PossibleDuplicate {
  reason: "normalized_title";
  normalized_title: string;
  source_indices: number[][];
  titles: string[];
  note: string;
}

export interface DedupeRecordsReport {
  operation: "dedupe";
  auto_merged: 0;
  groups: DedupeGroup[];
  possible_duplicates: PossibleDuplicate[];
  conflicts: DedupeFieldConflict[];
  summary: {
    input_records: number;
    unique_groups: number;
    duplicate_groups: number;
    grouped_records: number;
    possible_duplicates: number;
    conflicts: number;
  };
}

export interface DownloadAlternativeSource {
  source: string;
  url: string;
  note: string;
}

export interface DownloadManifest {
  downloadStatus: "downloaded" | "verification_required" | "failed";
  requestedUrl: string;
  finalUrl: string | null;
  httpStatus: number | null;
  contentType: string | null;
  bytes: number | null;
  sha256: string | null;
  pdfVerificationStatus: "valid_pdf" | "invalid_or_missing";
  paperIdentityStatus: PaperIdentityStatus;
  engine: "browser" | "http";
  candidatesTried: string[];
  failureKind: DownloadFailureKind | null;
  errorCategory?: ErrorCategory | null;
  retryAfter?: string | null;
  errorMessage: string | null;
  warnings: string[];
  alternativeSources?: DownloadAlternativeSource[];
}

export interface DownloadLiteratureResult {
  path: string | null;
  quarantinedPath?: string | null;
  manifest: DownloadManifest;
  identityCheck?: VerifyPdfResult;
  cleanedLinks?: Array<{ path: string; target?: string }>;
}

export interface VerifyPdfEvidence {
  source: string;
  strength: "strong" | "medium" | "weak";
  page: number;
  field: string;
  snippet: string;
}

export interface VerifyPdfResult {
  outcome: VerifyPdfOutcome;
  statusDetail: VerifyPdfStatusDetail;
  ocrRequired: boolean;
  pdfPath: string;
  pdfVerificationStatus: "valid_pdf" | "invalid_pdf";
  found: {
    title: string | null;
    authors: string[];
    doi: string | null;
    arxivId: string | null;
  };
  matchedFields: string[];
  mismatchedFields: string[];
  missingInPdfFields: string[];
  evidence: VerifyPdfEvidence[];
  note: string;
}

export interface ExportCitationKeyRecord {
  recordIndex: number;
  key: string;
  baseKey: string;
  renamed: boolean;
}

export interface ExportLiteratureResult {
  format: ExportFormat;
  content: string;
  outputPath: string | null;
  inputCount: number;
  outputCount: number;
  warnings: Array<{ recordIndex: number; field: string; reason: string }>;
  citationKeys?: ExportCitationKeyRecord[];
}

export interface ParsedArxivId {
  base: string;
  version: string | null;
  normalized: string;
}

function stripIdentifierUrl(
  value: string,
  hostnames: string | readonly string[],
  prefix: RegExp,
): string {
  const text = value.trim();
  try {
    const url = new URL(text);
    const accepted = Array.isArray(hostnames) ? hostnames : [hostnames];
    if (accepted.includes(url.hostname.toLowerCase())) {
      return decodeURIComponent(url.pathname.replace(prefix, "").replace(/^\/+/, ""));
    }
  } catch {
    // 非 URL 原样返回，交由后续格式校验处理。
  }
  return text;
}

export function normalizeDoi(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let normalized = stripIdentifierUrl(value, ["doi.org", "dx.doi.org", "www.doi.org"], /^\/+?/);
  normalized = normalized.replace(/^doi\s*:\s*/i, "").trim().replace(/[.,;)\]]+$/, "").toLowerCase();
  return /^10\.\d{4,9}\/[^\s]+$/i.test(normalized) ? normalized : null;
}

export function parseArxivId(value: unknown): ParsedArxivId | null {
  if (typeof value !== "string") return null;
  let normalized = value.trim();
  if (/^https?:\/\//i.test(normalized)) {
    let url: URL;
    try {
      url = new URL(normalized);
    } catch {
      return null;
    }
    if (url.hostname.toLowerCase() !== "arxiv.org") return null;
    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return null;
    }
    if (pathname.startsWith("/abs/")) {
      normalized = pathname.slice("/abs/".length);
      if (normalized.toLowerCase().endsWith(".pdf")) return null;
    } else if (pathname.startsWith("/pdf/")) {
      normalized = pathname.slice("/pdf/".length);
      if (normalized.toLowerCase().endsWith(".pdf")) normalized = normalized.slice(0, -4);
    } else {
      return null;
    }
  } else {
    normalized = normalized.replace(/^arxiv\s*:\s*/i, "");
  }
  normalized = normalized.trim();
  const match = /^(\d{2}(?:0[1-9]|1[0-2])\.\d{4,5}|[a-z][a-z0-9.-]*\/\d{2}(?:0[1-9]|1[0-2])\d{3})(v[1-9]\d*)?$/i.exec(
    normalized,
  );
  if (!match) return null;
  const basePart = match[1]!;
  const versionPart = match[2] ?? null;
  const sequence = basePart.includes(".") ? basePart.split(".").at(-1)! : basePart.slice(-3);
  if (/^0+$/.test(sequence)) return null;
  return {
    base: basePart.toLowerCase(),
    version: versionPart?.toLowerCase() ?? null,
    normalized: `${basePart.toLowerCase()}${versionPart?.toLowerCase() ?? ""}`,
  };
}

export function normalizePmid(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const asString = String(value);
  let normalized = stripIdentifierUrl(asString, "pubmed.ncbi.nlm.nih.gov", /^\/+?/);
  normalized = normalized.replace(/^pmid\s*:\s*/i, "").replace(/\/+$/, "").trim();
  if (!/^\d{1,9}$/.test(normalized)) return null;
  if (/^0+$/.test(normalized)) return null;
  return normalized.replace(/^0+(?=\d)/, "");
}

export function normalizeTitle(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractFirstAuthorSurname(author: string | undefined | null): string | null {
  if (!author || !author.trim()) return null;
  const cleaned = author.trim();
  if (cleaned.includes(",")) {
    const family = cleaned.split(",")[0]?.trim();
    return family ? family.toLocaleLowerCase("en-US") : null;
  }
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  const last = tokens.at(-1);
  return last ? last.toLocaleLowerCase("en-US") : null;
}
