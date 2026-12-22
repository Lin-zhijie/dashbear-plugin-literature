import type { DownloadAlternativeSource } from "./literature.js";

/** 三类来源共享的机器错误码。具体 HTTP 状态仍保留在 httpStatus。 */
export const errorCategoryValues = [
  "daily_budget_exhausted", "http_429", "http_401", "http_402", "http_403", "http_404",
  "http_4xx", "http_5xx", "timeout", "network_error", "unknown", "malformed_response",
  "parse_error", "invalid_pdf", "io_error", "verification_required", "dns_resolution_failed",
  "connection_timeout", "connection_refused_or_reset", "tls_error", "output_exists",
  "no_pdf_link", "download_failed", "identity_mismatch", "identity_mismatch_precheck", "identity_unconfirmed",
  "browser_worker_failed", "paywall", "non_standard_source_patent",
] as const;
export type ErrorCategory = typeof errorCategoryValues[number];

export function httpCategory(status: number | null): ErrorCategory {
  switch (status) {
    case 401: case 402: case 403: case 404: case 429: return `http_${status}`;
    default: return status && status >= 500 ? "http_5xx" : status && status >= 400 ? "http_4xx" : "unknown";
  }
}

export const gapKinds = ["quota_exhausted_today", "rate_limited_retryable", "source_unavailable",
  "paywall_manual", "qa_mismatch", "non_standard_source_patent"] as const;
export interface Gap {
  kind: typeof gapKinds[number];
  retryable: boolean;
  retryAfter: string | null;
  reason: string;
  nextAction: string;
  alternatives: DownloadAlternativeSource[];
}

interface Evidence {
  outcome?: unknown;
  downloadStatus?: unknown;
  errorCategory?: unknown;
  failureKind?: unknown;
  paperIdentityStatus?: unknown;
  publicationType?: unknown;
  httpStatus?: unknown;
  retryAfter?: unknown;
  alternativeSources?: DownloadAlternativeSource[];
}

/** 仅读取已有回执，不访问来源。没有失败证据时不把未尝试说成来源故障。 */
export function deriveGap(e: Evidence): Gap | null {
  const code = e.errorCategory;
  const gap = (kind: Gap["kind"], retryable: boolean, reason: string, nextAction: string): Gap => ({
    kind, retryable, reason, nextAction,
    retryAfter: typeof e.retryAfter === "string" ? e.retryAfter : null,
    alternatives: e.alternativeSources ?? [],
  });
  if (e.paperIdentityStatus === "unconfirmed" || code === "identity_unconfirmed")
    return gap("qa_mismatch", false, "身份依据不足", "查看待复核候选与核验回执，补齐独立书目后再核验。");
  if (e.paperIdentityStatus === "contradicted" || (e.downloadStatus === "downloaded" && e.paperIdentityStatus === "unverified") ||
      e.paperIdentityStatus === "mismatch" || e.paperIdentityStatus === "unreadable" ||
      code === "identity_mismatch" || code === "identity_mismatch_precheck")
    return gap("qa_mismatch", false, "正文身份冲突或无法核验", "人工核对题名、版本和 DOI 后用 library attach 补入正确原件。");
  if (code === "non_standard_source_patent" || /patent|专利/i.test(String(e.publicationType ?? "")))
    return gap("non_standard_source_patent", false, "专利需单独核对", "按公开号在官方专利数据库核对原件。");
  if (code === "daily_budget_exhausted")
    return gap("quota_exhausted_today", false, "当日配额耗尽", "等待配额重置或换源，今天不要反复重试。");
  if (e.failureKind === "VerificationRequired" || e.downloadStatus === "verification_required" ||
      code === "verification_required" || code === "paywall" || /^http_40[123]$/.test(String(code)) ||
      [401,402,403].includes(Number(e.httpStatus)))
    return gap("paywall_manual", false, "来源需要授权或人工验证", "在来源页人工完成授权，或查合法开放版本，取得后用 library attach。");
  if (e.outcome === "rate_limited" || code === "http_429" || e.httpStatus === 429)
    return gap("rate_limited_retryable", true, "来源暂时限流", "遵守 Retry-After，退避后重试或换源。");
  if (code === "output_exists") return null;
  if (e.outcome === "timeout" || e.outcome === "unavailable" || e.failureKind === "DownloadError" ||
      e.downloadStatus === "failed" || code)
    return gap("source_unavailable", true, "本次来源不可用", "保留回执，检查来源地址或换源重试。");
  return null;
}
