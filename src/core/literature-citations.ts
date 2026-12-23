import { httpCategory, type ErrorCategory } from "../domain/literature-gap.js";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  normalizeDoi,
  normalizeTitle,
  parseArxivId,
  type CitationDirection,
  type CitationEntry,
  type CitationSeedInput,
  type CitationSeedResult,
  type CitationSource,
  type CitationSourceOutcome,
  type CoCitationEntry,
  type LiteratureCitationsResult,
  type SearchOutcomeStatus,
} from "../domain/literature.js";
import { crossrefMailto } from "./env.js";
import { extractPdfTextAndMetadata, validatePdfBytes } from "./literature-download.js";
import type { FetchLike, LiteratureSourcesRuntime, NowLike, SleepLike } from "./literature-sources.js";

export interface CitationsLookupCommand {
  seeds: CitationSeedInput[];
  direction?: CitationDirection;
  sources?: CitationSource[];
  limitPerSeed?: number;
  timeoutMs?: number;
  maxRetries?: number;
  mailto?: string;
}

interface HttpAttemptResult {
  response: Response | null;
  httpStatus: number | null;
  retryCount: number;
  retryAfter: string | null;
  failureOutcome: Exclude<SearchOutcomeStatus, "succeeded" | "empty"> | null;
  errorCategory: ErrorCategory | null;
  note: string | null;
}

const DEFAULT_BACKWARD_SOURCES: readonly CitationSource[] = [
  "crossref",
  "semanticscholar",
  "openalex",
  "pdf",
];

const DEFAULT_FORWARD_SOURCES: readonly CitationSource[] = [
  "semanticscholar",
  "openalex",
  "opencitations",
];

const defaultSleep: SleepLike = ms => new Promise(resolve => setTimeout(resolve, ms));

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const seconds = Number(headerValue.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 10_000);
  }
  const timestamp = Date.parse(headerValue);
  if (!Number.isNaN(timestamp)) {
    return Math.min(Math.max(0, timestamp - Date.now()), 10_000);
  }
  return null;
}

function isAbortError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "AbortError" || error.name === "TimeoutError" || /timed? ?out/i.test(error.message);
}

function parseYear(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 1800 && value <= 2100) {
    return value;
  }
  if (typeof value === "string") {
    const match = /\b(1[89]\d{2}|20\d{2})\b/.exec(value);
    if (match?.[1]) return Number(match[1]);
  }
  return null;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed.length > 0 ? trimmed : null;
}

function cleanSnippet(value: string, maxLen = 320): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length <= maxLen ? normalized : `${normalized.slice(0, maxLen - 1)}…`;
}

function entryIdentityKey(entry: Pick<CitationEntry, "doi" | "arxivId" | "title" | "unstructured">): string | null {
  const doi = normalizeDoi(entry.doi);
  if (doi) return `doi:${doi}`;
  const arxiv = parseArxivId(entry.arxivId);
  if (arxiv) return `arxiv:${arxiv.base}`;
  const titleNorm = normalizeTitle(entry.title);
  if (titleNorm.length >= 6) return `title:${titleNorm}`;
  const rawNorm = normalizeTitle(entry.unstructured);
  if (rawNorm.length >= 12) return `raw:${rawNorm.slice(0, 120)}`;
  return null;
}

function mergeCitationEntries(existing: CitationEntry, incoming: CitationEntry): CitationEntry {
  return {
    direction: existing.direction,
    source: existing.source,
    title: existing.title ?? incoming.title,
    authors: existing.authors.length > 0 ? existing.authors : incoming.authors,
    year: existing.year ?? incoming.year,
    venue: existing.venue ?? incoming.venue,
    doi: existing.doi ?? incoming.doi,
    arxivId: existing.arxivId ?? incoming.arxivId,
    url: existing.url ?? incoming.url,
    citationCount: existing.citationCount ?? incoming.citationCount,
    unstructured: existing.unstructured ?? incoming.unstructured,
    isInfluential: existing.isInfluential === true || incoming.isInfluential === true
      ? true
      : (existing.isInfluential ?? incoming.isInfluential),
  };
}

function deduplicateEntries(entries: CitationEntry[], limit: number): CitationEntry[] {
  const map = new Map<string, CitationEntry>();
  const extras: CitationEntry[] = [];
  for (const entry of entries) {
    const key = entryIdentityKey(entry);
    if (!key) {
      extras.push(entry);
      continue;
    }
    const prev = map.get(key);
    map.set(key, prev ? mergeCitationEntries(prev, entry) : entry);
  }
  return [...map.values(), ...extras].slice(0, limit);
}

/**
 * 从本地 PDF 抽取的页文本中定位 References / Bibliography 段落，确定性解析引用条目。
 * 作为外部 API 限流/无 DOI 时的可靠兜底，不猜测、不联网。
 */
export function extractReferencesFromPdfPages(pages: string[], limit: number): CitationEntry[] {
  if (pages.length === 0) return [];
  const fullText = pages.join("\n");
  // 从后向前查找独立的 References / Bibliography 标题（兼容 IEEE small-caps 拆分如 "R\nEFERENCES"）
  const headingMatches = [
    ...fullText.matchAll(/(?:^|\n)\s*(?:(?:\d+\.?|[IVX]+\.?)\s+)?(?:r\s*eferences|b\s*ibliography)\b[^\n]{0,30}(?:\n|$)/gi),
  ];
  let refSection = "";
  if (headingMatches.length > 0) {
    const lastMatch = headingMatches.at(-1)!;
    const startPos = (lastMatch.index ?? 0) + lastMatch[0].length;
    refSection = fullText.slice(startPos);
  } else {
    // 若 PDF 未提取出显式标题行，但尾页包含行首 [1]...[2] 引用条目，截取最后 35% 文本尝试解析
    const tail = fullText.slice(Math.floor(fullText.length * 0.6));
    if (/(?:^|\n)\s*\[\s*1\s*\][\s\S]{10,600}(?:^|\n)\s*\[\s*2\s*\]/.test(tail)) {
      refSection = tail;
    }
  }
  if (!refSection.trim()) return [];

  // 裁剪尾部的 Appendix / Biography 等明显非引文区块
  const stopMatch = /(?:^|\n)\s*(?:a\s*ppendix\b|b\s*iographies\b|a\s*cknowledg(?:e)?ments\b|author\s+biograph)/i.exec(refSection);
  if (stopMatch && stopMatch.index > 200) {
    refSection = refSection.slice(0, stopMatch.index);
  }

  const rawItems: string[] = [];
  // 优先解析行首方括号编号格式：[1] Author, "Title", ...（避免把正文句内 [12] 误拆成条目）
  const bracketMatches = [...refSection.matchAll(/(?:^|\n)\s*\[(\d{1,3})\]\s+/g)];
  if (bracketMatches.length >= 2) {
    for (let i = 0; i < bracketMatches.length; i += 1) {
      const start = (bracketMatches[i]!.index ?? 0) + bracketMatches[i]![0].length;
      const end = i + 1 < bracketMatches.length ? (bracketMatches[i + 1]!.index ?? refSection.length) : refSection.length;
      const chunk = refSection.slice(start, end).replace(/\s+/g, " ").trim();
      if (chunk.length >= 16) rawItems.push(chunk);
    }
  } else {
    // 其次解析行首数字编号：1. Author... / 2. Author...
    const numberedMatches = [...refSection.matchAll(/(?:^|\n)\s*(\d{1,3})\.\s+/g)];
    if (numberedMatches.length >= 2) {
      for (let i = 0; i < numberedMatches.length; i += 1) {
        const start = (numberedMatches[i]!.index ?? 0) + numberedMatches[i]![0].length;
        const end = i + 1 < numberedMatches.length ? (numberedMatches[i + 1]!.index ?? refSection.length) : refSection.length;
        const chunk = refSection.slice(start, end).replace(/\s+/g, " ").trim();
        if (chunk.length >= 16) rawItems.push(chunk);
      }
    } else {
      // 兜底：按行提取含 DOI 或 arXiv ID 的条目
      for (const line of refSection.split(/\r?\n/)) {
        const cleaned = line.trim();
        if (cleaned.length >= 16 && (/\b10\.\d{4,9}\//i.test(cleaned) || /\barXiv\s*:/i.test(cleaned))) {
          rawItems.push(cleaned);
        }
      }
    }
  }

  const entries: CitationEntry[] = [];
  for (const raw of rawItems) {
    if (entries.length >= limit) break;
    const doiMatch = /\b(10\.\d{4,9}\/[^\s"'<>)\]&,;]+)/i.exec(raw);
    const doi = doiMatch?.[1] ? normalizeDoi(doiMatch[1]) : null;
    const arxivMatch = /\barXiv\s*:\s*(\d{4}\.\d{4,5}(?:v\d+)?|[a-z][a-z0-9.-]*\/\d{7}(?:v\d+)?)/i.exec(raw);
    const arxivParsed = arxivMatch?.[1] ? parseArxivId(arxivMatch[1]) : null;
    const yearMatches = [...raw.matchAll(/\b(19[5-9]\d|20[0-3]\d)\b/g)];
    const year = yearMatches.length > 0 ? Number(yearMatches.at(-1)![1]) : null;

    // 标题启发式提取：优先双引号/弯引号（IEEE 格式），其次跳过作者缩写，取第一个较长的非场馆句子
    let title: string | null = null;
    const quotedMatch = /["“]([^"”]{8,240})["”]/.exec(raw);
    if (quotedMatch?.[1]) {
      title = quotedMatch[1].replace(/[.,;:]+$/, "").trim();
    } else {
      const segments = raw.split(/\.\s+/).map(s => s.trim()).filter(Boolean);
      for (let idx = 1; idx < segments.length; idx += 1) {
        const candidate = segments[idx]!.replace(/[.,;:]+$/, "").trim();
        if (
          candidate.length >= 12
          && candidate.length <= 240
          && !/^(?:in\s+proc|proceedings|ieee|acm|usenix|springer|elsevier|vol\.|pp\.|et\s+al\b|doi\b|http|arxiv)/i.test(candidate)
          && !/^[A-Z]\.?\s+[A-Z][a-z]+(?:,\s*[A-Z]\.?\s+[A-Z][a-z]+)*$/.test(candidate)
        ) {
          title = candidate;
          break;
        }
      }
    }

    entries.push({
      direction: "reference",
      source: "pdf",
      title,
      authors: [],
      year,
      venue: null,
      doi,
      arxivId: arxivParsed?.normalized ?? null,
      url: doi ? `https://doi.org/${doi}` : (arxivParsed ? `https://arxiv.org/abs/${arxivParsed.base}` : null),
      citationCount: null,
      unstructured: cleanSnippet(raw),
      isInfluential: null,
    });
  }

  return deduplicateEntries(entries, limit);
}

function parseCrossrefReference(raw: Record<string, unknown>): CitationEntry | null {
  const doi = normalizeDoi(raw.DOI);
  const title = asNonEmptyString(raw["article-title"]) ?? asNonEmptyString(raw["volume-title"]);
  const unstructured = asNonEmptyString(raw.unstructured);
  const author = asNonEmptyString(raw.author);
  const venue = asNonEmptyString(raw["journal-title"]) ?? asNonEmptyString(raw["series-title"]);
  const year = parseYear(raw.year) ?? parseYear(unstructured);
  const arxivMatch = unstructured ? /\barXiv\s*:\s*(\d{4}\.\d{4,5}(?:v\d+)?)/i.exec(unstructured) : null;
  const arxivParsed = arxivMatch?.[1] ? parseArxivId(arxivMatch[1]) : null;

  if (!doi && !title && !unstructured && !arxivParsed) return null;

  return {
    direction: "reference",
    source: "crossref",
    title,
    authors: author ? [author] : [],
    year,
    venue,
    doi,
    arxivId: arxivParsed?.normalized ?? null,
    url: doi ? `https://doi.org/${doi}` : (arxivParsed ? `https://arxiv.org/abs/${arxivParsed.base}` : null),
    citationCount: null,
    unstructured: unstructured ? cleanSnippet(unstructured) : null,
    isInfluential: null,
  };
}

function parseSemanticScholarEdge(
  raw: Record<string, unknown>,
  direction: "reference" | "citation",
): CitationEntry | null {
  const paper = (direction === "reference" ? raw.citedPaper : raw.citingPaper) as Record<string, unknown> | undefined;
  if (!paper || typeof paper !== "object") return null;

  const externalIds = (paper.externalIds && typeof paper.externalIds === "object")
    ? (paper.externalIds as Record<string, unknown>)
    : {};
  const doi = normalizeDoi(externalIds.DOI);
  const arxivParsed = parseArxivId(externalIds.ArXiv);
  const title = asNonEmptyString(paper.title);
  const authors = Array.isArray(paper.authors)
    ? paper.authors
      .map(item => (item && typeof item === "object" ? asNonEmptyString((item as Record<string, unknown>).name) : null))
      .filter((name): name is string => Boolean(name))
    : [];
  const year = parseYear(paper.year);
  const venue = asNonEmptyString(paper.venue);
  const citationCount = typeof paper.citationCount === "number" && Number.isFinite(paper.citationCount)
    ? paper.citationCount
    : null;
  const url = asNonEmptyString(paper.url)
    ?? (doi ? `https://doi.org/${doi}` : (arxivParsed ? `https://arxiv.org/abs/${arxivParsed.base}` : null));
  const isInfluential = typeof raw.isInfluential === "boolean" ? raw.isInfluential : null;

  if (!doi && !arxivParsed && !title) return null;

  return {
    direction,
    source: "semanticscholar",
    title,
    authors,
    year,
    venue,
    doi,
    arxivId: arxivParsed?.normalized ?? null,
    url,
    citationCount,
    unstructured: null,
    isInfluential,
  };
}

function parseOpenAlexWork(
  work: Record<string, unknown>,
  direction: "reference" | "citation",
): CitationEntry | null {
  const doi = normalizeDoi(work.doi);
  const title = asNonEmptyString(work.title) ?? asNonEmptyString(work.display_name);
  const year = parseYear(work.publication_year);
  const authors = Array.isArray(work.authorships)
    ? work.authorships
      .map(item => {
        if (!item || typeof item !== "object") return null;
        const author = (item as Record<string, unknown>).author as Record<string, unknown> | undefined;
        return asNonEmptyString(author?.display_name);
      })
      .filter((name): name is string => Boolean(name))
    : [];
  const primaryLoc = work.primary_location as Record<string, unknown> | undefined;
  const sourceObj = primaryLoc?.source as Record<string, unknown> | undefined;
  const venue = asNonEmptyString(sourceObj?.display_name);
  const citationCount = typeof work.cited_by_count === "number" && Number.isFinite(work.cited_by_count)
    ? work.cited_by_count
    : null;
  const landingUrl = asNonEmptyString(primaryLoc?.landing_page_url) ?? asNonEmptyString(work.id);

  if (!doi && !title) return null;

  return {
    direction,
    source: "openalex",
    title,
    authors,
    year,
    venue,
    doi,
    arxivId: null,
    url: doi ? `https://doi.org/${doi}` : landingUrl,
    citationCount,
    unstructured: null,
    isInfluential: null,
  };
}

function parseOpenCitationsRow(raw: Record<string, unknown>): CitationEntry | null {
  // OpenCitations index/api/v2 返回字段如 citing: "omid:br/... doi:10.xxxx/..."
  const citingRaw = asNonEmptyString(raw.citing);
  if (!citingRaw) return null;
  let doi: string | null = null;
  for (const token of citingRaw.split(/\s+/)) {
    if (/^doi:/i.test(token)) {
      doi = normalizeDoi(token);
      if (doi) break;
    }
  }
  if (!doi) {
    doi = normalizeDoi(citingRaw);
  }
  if (!doi) return null;
  const year = parseYear(raw.creation);
  return {
    direction: "citation",
    source: "opencitations",
    title: null,
    authors: [],
    year,
    venue: null,
    doi,
    arxivId: null,
    url: `https://doi.org/${doi}`,
    citationCount: null,
    unstructured: null,
    isInfluential: null,
  };
}

export class LiteratureCitationsClient {
  private readonly fetchFn: FetchLike;
  private readonly sleepFn: SleepLike;
  private readonly nowFn: NowLike;
  private readonly defaultMailto: string;
  private readonly semanticScholarApiKey: string | undefined;

  constructor(runtime: LiteratureSourcesRuntime = {}) {
    this.fetchFn = runtime.fetchFn ?? ((input, init) => fetch(input, init));
    this.sleepFn = runtime.sleepFn ?? defaultSleep;
    this.nowFn = runtime.nowFn ?? (() => Date.now());
    this.defaultMailto = runtime.crossrefMailto ?? crossrefMailto() ?? "research@dashbear-literature.local";
    this.semanticScholarApiKey = runtime.semanticScholarApiKey ?? process.env.SEMANTIC_SCHOLAR_API_KEY;
  }

  private async fetchWithDiscipline(
    source: CitationSource,
    url: string,
    headers: Record<string, string>,
    timeoutMs: number,
    maxRetries: number,
  ): Promise<HttpAttemptResult> {
    let retryCount = 0;
    let lastStatus: number | null = null;
    let lastRetryAfter: string | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await this.fetchFn(url, {
          method: "GET",
          headers,
          signal: controller.signal,
        });
        clearTimeout(timer);
        lastStatus = response.status;
        lastRetryAfter = response.headers.get("retry-after");

        if (response.status === 429) {
          const remaining = response.headers.get("x-ratelimit-remaining");
          if (source === "openalex" && remaining !== null && remaining.trim() === "0") {
            return {
              response: null,
              httpStatus: 429,
              retryCount,
              retryAfter: lastRetryAfter,
              failureOutcome: "rate_limited",
              errorCategory: "daily_budget_exhausted",
              note: "OpenAlex daily rate limit budget exhausted (X-RateLimit-Remaining: 0); switch to Crossref / Semantic Scholar / OpenCitations / local PDF fallback.",
            };
          }
          if (attempt < maxRetries) {
            retryCount += 1;
            const delay = parseRetryAfterMs(lastRetryAfter) ?? Math.min(800 * (2 ** attempt), 6000);
            await this.sleepFn(delay);
            continue;
          }
          return {
            response: null,
            httpStatus: 429,
            retryCount,
            retryAfter: lastRetryAfter,
            failureOutcome: "rate_limited",
            errorCategory: "http_429",
            note: `Source ${source} returned HTTP 429 after ${retryCount} retries.`,
          };
        }

        if (response.status >= 500) {
          if (attempt < maxRetries) {
            retryCount += 1;
            await this.sleepFn(Math.min(500 * (2 ** attempt), 3000));
            continue;
          }
          return {
            response: null,
            httpStatus: response.status,
            retryCount,
            retryAfter: lastRetryAfter,
            failureOutcome: "unavailable",
            errorCategory: httpCategory(response.status),
            note: `Source ${source} returned HTTP ${response.status}.`,
          };
        }

        return {
          response,
          httpStatus: response.status,
          retryCount,
          retryAfter: lastRetryAfter,
          failureOutcome: null,
          errorCategory: null,
          note: null,
        };
      } catch (error) {
        clearTimeout(timer);
        if (isAbortError(error)) {
          return {
            response: null,
            httpStatus: lastStatus,
            retryCount,
            retryAfter: lastRetryAfter,
            failureOutcome: "timeout",
            errorCategory: "timeout",
            note: `Request to ${source} timed out after ${timeoutMs}ms.`,
          };
        }
        if (attempt < maxRetries) {
          retryCount += 1;
          await this.sleepFn(Math.min(500 * (2 ** attempt), 3000));
          continue;
        }
        return {
          response: null,
          httpStatus: lastStatus,
          retryCount,
          retryAfter: lastRetryAfter,
          failureOutcome: "unavailable",
          errorCategory: "network_error",
          note: error instanceof Error ? error.message : String(error),
        };
      }
    }

    return {
      response: null,
      httpStatus: lastStatus,
      retryCount,
      retryAfter: lastRetryAfter,
      failureOutcome: "unavailable",
      errorCategory: "unknown",
      note: `Exhausted attempts for ${source}.`,
    };
  }

  private async fetchCrossrefReferences(
    doi: string,
    limit: number,
    timeoutMs: number,
    maxRetries: number,
    mailto: string,
    ua: string,
  ): Promise<{ outcome: CitationSourceOutcome; entries: CitationEntry[] }> {
    const endpoint = `https://api.crossref.org/works/${encodeURIComponent(doi)}?mailto=${encodeURIComponent(mailto)}`;
    const attempt = await this.fetchWithDiscipline("crossref", endpoint, {
      "User-Agent": ua,
      Accept: "application/json",
    }, timeoutMs, maxRetries);

    if (attempt.failureOutcome || !attempt.response) {
      return {
        outcome: {
          direction: "references",
          source: "crossref",
          endpoint,
          httpStatus: attempt.httpStatus,
          returned: 0,
          outcome: attempt.failureOutcome ?? "unavailable",
          retryCount: attempt.retryCount,
          retryAfter: attempt.retryAfter,
          errorCategory: attempt.errorCategory,
          note: attempt.note,
        },
        entries: [],
      };
    }

    if (attempt.httpStatus === 404) {
      return {
        outcome: {
          direction: "references",
          source: "crossref",
          endpoint,
          httpStatus: 404,
          returned: 0,
          outcome: "empty",
          retryCount: attempt.retryCount,
          retryAfter: null,
          errorCategory: null,
          note: "DOI not found in Crossref.",
        },
        entries: [],
      };
    }

    if (!attempt.response.ok) {
      return {
        outcome: {
          direction: "references",
          source: "crossref",
          endpoint,
          httpStatus: attempt.httpStatus,
          returned: 0,
          outcome: "unavailable",
          retryCount: attempt.retryCount,
          retryAfter: attempt.retryAfter,
          errorCategory: httpCategory(attempt.httpStatus),
          note: `Crossref returned HTTP ${attempt.httpStatus}.`,
        },
        entries: [],
      };
    }

    try {
      const payload = await attempt.response.json() as { message?: { reference?: Record<string, unknown>[] } };
      const refs = Array.isArray(payload.message?.reference) ? payload.message.reference : [];
      const entries = refs
        .map(parseCrossrefReference)
        .filter((item): item is CitationEntry => item !== null)
        .slice(0, limit);
      return {
        outcome: {
          direction: "references",
          source: "crossref",
          endpoint,
          httpStatus: attempt.httpStatus,
          returned: entries.length,
          outcome: entries.length > 0 ? "succeeded" : "empty",
          retryCount: attempt.retryCount,
          retryAfter: null,
          errorCategory: null,
          note: entries.length === 0 ? "Crossref work record does not expose open reference list." : null,
        },
        entries,
      };
    } catch (error) {
      return {
        outcome: {
          direction: "references",
          source: "crossref",
          endpoint,
          httpStatus: attempt.httpStatus,
          returned: 0,
          outcome: "unavailable",
          retryCount: attempt.retryCount,
          retryAfter: null,
          errorCategory: "parse_error",
          note: error instanceof Error ? error.message : String(error),
        },
        entries: [],
      };
    }
  }

  private async fetchSemanticScholar(
    paperId: string,
    direction: "references" | "citations",
    limit: number,
    timeoutMs: number,
    maxRetries: number,
    ua: string,
  ): Promise<{ outcome: CitationSourceOutcome; entries: CitationEntry[] }> {
    const fields = "title,authors,year,venue,externalIds,citationCount,url,isInfluential";
    const cappedLimit = Math.min(limit, 200);
    const endpoint = `https://api.semanticscholar.org/graph/v1/paper/${encodeURIComponent(paperId)}/${direction}?fields=${encodeURIComponent(fields)}&limit=${cappedLimit}`;
    const headers: Record<string, string> = {
      "User-Agent": ua,
      Accept: "application/json",
    };
    if (this.semanticScholarApiKey) {
      headers["x-api-key"] = this.semanticScholarApiKey;
    }

    const attempt = await this.fetchWithDiscipline("semanticscholar", endpoint, headers, timeoutMs, maxRetries);
    if (attempt.failureOutcome || !attempt.response) {
      return {
        outcome: {
          direction,
          source: "semanticscholar",
          endpoint,
          httpStatus: attempt.httpStatus,
          returned: 0,
          outcome: attempt.failureOutcome ?? "unavailable",
          retryCount: attempt.retryCount,
          retryAfter: attempt.retryAfter,
          errorCategory: attempt.errorCategory,
          note: attempt.note,
        },
        entries: [],
      };
    }

    if (attempt.httpStatus === 404) {
      return {
        outcome: {
          direction,
          source: "semanticscholar",
          endpoint,
          httpStatus: 404,
          returned: 0,
          outcome: "empty",
          retryCount: attempt.retryCount,
          retryAfter: null,
          errorCategory: null,
          note: "Paper identifier not indexed in Semantic Scholar.",
        },
        entries: [],
      };
    }

    if (!attempt.response.ok) {
      return {
        outcome: {
          direction,
          source: "semanticscholar",
          endpoint,
          httpStatus: attempt.httpStatus,
          returned: 0,
          outcome: "unavailable",
          retryCount: attempt.retryCount,
          retryAfter: attempt.retryAfter,
          errorCategory: httpCategory(attempt.httpStatus),
          note: `Semantic Scholar returned HTTP ${attempt.httpStatus}.`,
        },
        entries: [],
      };
    }

    try {
      const payload = await attempt.response.json() as { data?: Record<string, unknown>[] };
      const rows = Array.isArray(payload.data) ? payload.data : [];
      const edgeDir = direction === "references" ? "reference" : "citation";
      const entries = rows
        .map(row => parseSemanticScholarEdge(row, edgeDir))
        .filter((item): item is CitationEntry => item !== null)
        .slice(0, limit);
      return {
        outcome: {
          direction,
          source: "semanticscholar",
          endpoint,
          httpStatus: attempt.httpStatus,
          returned: entries.length,
          outcome: entries.length > 0 ? "succeeded" : "empty",
          retryCount: attempt.retryCount,
          retryAfter: null,
          errorCategory: null,
          note: null,
        },
        entries,
      };
    } catch (error) {
      return {
        outcome: {
          direction,
          source: "semanticscholar",
          endpoint,
          httpStatus: attempt.httpStatus,
          returned: 0,
          outcome: "unavailable",
          retryCount: attempt.retryCount,
          retryAfter: null,
          errorCategory: "parse_error",
          note: error instanceof Error ? error.message : String(error),
        },
        entries: [],
      };
    }
  }

  private async fetchOpenAlex(
    doi: string,
    direction: "references" | "citations",
    limit: number,
    timeoutMs: number,
    maxRetries: number,
    mailto: string,
    ua: string,
  ): Promise<{ outcome: CitationSourceOutcome; entries: CitationEntry[] }> {
    const workUrl = `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}?select=id,referenced_works&mailto=${encodeURIComponent(mailto)}`;
    const workAttempt = await this.fetchWithDiscipline("openalex", workUrl, {
      "User-Agent": ua,
      Accept: "application/json",
    }, timeoutMs, maxRetries);

    if (workAttempt.failureOutcome || !workAttempt.response) {
      return {
        outcome: {
          direction,
          source: "openalex",
          endpoint: workUrl,
          httpStatus: workAttempt.httpStatus,
          returned: 0,
          outcome: workAttempt.failureOutcome ?? "unavailable",
          retryCount: workAttempt.retryCount,
          retryAfter: workAttempt.retryAfter,
          errorCategory: workAttempt.errorCategory,
          note: workAttempt.note,
          ...(workAttempt.errorCategory === "daily_budget_exhausted" ? { recoverableToday: false } : {}),
        },
        entries: [],
      };
    }

    if (workAttempt.httpStatus === 404) {
      return {
        outcome: {
          direction,
          source: "openalex",
          endpoint: workUrl,
          httpStatus: 404,
          returned: 0,
          outcome: "empty",
          retryCount: workAttempt.retryCount,
          retryAfter: null,
          errorCategory: null,
          note: "DOI not found in OpenAlex.",
        },
        entries: [],
      };
    }

    if (!workAttempt.response.ok) {
      return {
        outcome: {
          direction,
          source: "openalex",
          endpoint: workUrl,
          httpStatus: workAttempt.httpStatus,
          returned: 0,
          outcome: "unavailable",
          retryCount: workAttempt.retryCount,
          retryAfter: workAttempt.retryAfter,
          errorCategory: httpCategory(workAttempt.httpStatus),
          note: `OpenAlex returned HTTP ${workAttempt.httpStatus}.`,
        },
        entries: [],
      };
    }

    let openAlexId: string | null = null;
    let referencedWorks: string[] = [];
    try {
      const workJson = await workAttempt.response.json() as { id?: string; referenced_works?: string[] };
      openAlexId = asNonEmptyString(workJson.id);
      referencedWorks = Array.isArray(workJson.referenced_works)
        ? workJson.referenced_works.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        : [];
    } catch (error) {
      return {
        outcome: {
          direction,
          source: "openalex",
          endpoint: workUrl,
          httpStatus: workAttempt.httpStatus,
          returned: 0,
          outcome: "unavailable",
          retryCount: workAttempt.retryCount,
          retryAfter: null,
          errorCategory: "parse_error",
          note: error instanceof Error ? error.message : String(error),
        },
        entries: [],
      };
    }

    const selectFields = "id,doi,title,display_name,publication_year,authorships,primary_location,cited_by_count";
    let listEndpoint: string;
    if (direction === "references") {
      if (referencedWorks.length === 0) {
        return {
          outcome: {
            direction,
            source: "openalex",
            endpoint: workUrl,
            httpStatus: workAttempt.httpStatus,
            returned: 0,
            outcome: "empty",
            retryCount: workAttempt.retryCount,
            retryAfter: null,
            errorCategory: null,
            note: "OpenAlex work has 0 recorded referenced_works.",
          },
          entries: [],
        };
      }
      const shortIds = referencedWorks
        .slice(0, Math.min(limit, 50))
        .map(id => id.replace(/^https?:\/\/openalex\.org\//i, ""));
      listEndpoint = `https://api.openalex.org/works?filter=openalex:${encodeURIComponent(shortIds.join("|"))}&per-page=${Math.min(limit, 50)}&select=${selectFields}&mailto=${encodeURIComponent(mailto)}`;
    } else {
      if (!openAlexId) {
        return {
          outcome: {
            direction,
            source: "openalex",
            endpoint: workUrl,
            httpStatus: workAttempt.httpStatus,
            returned: 0,
            outcome: "empty",
            retryCount: workAttempt.retryCount,
            retryAfter: null,
            errorCategory: null,
            note: "OpenAlex did not return a work ID for forward citation lookup.",
          },
          entries: [],
        };
      }
      const shortWorkId = openAlexId.replace(/^https?:\/\/openalex\.org\//i, "");
      listEndpoint = `https://api.openalex.org/works?filter=cites:${encodeURIComponent(shortWorkId)}&sort=cited_by_count:desc&per-page=${Math.min(limit, 100)}&select=${selectFields}&mailto=${encodeURIComponent(mailto)}`;
    }

    const listAttempt = await this.fetchWithDiscipline("openalex", listEndpoint, {
      "User-Agent": ua,
      Accept: "application/json",
    }, timeoutMs, maxRetries);

    if (listAttempt.failureOutcome || !listAttempt.response) {
      return {
        outcome: {
          direction,
          source: "openalex",
          endpoint: listEndpoint,
          httpStatus: listAttempt.httpStatus,
          returned: 0,
          outcome: listAttempt.failureOutcome ?? "unavailable",
          retryCount: listAttempt.retryCount,
          retryAfter: listAttempt.retryAfter,
          errorCategory: listAttempt.errorCategory,
          note: listAttempt.note,
          ...(listAttempt.errorCategory === "daily_budget_exhausted" ? { recoverableToday: false } : {}),
        },
        entries: [],
      };
    }

    if (!listAttempt.response.ok) {
      return {
        outcome: {
          direction,
          source: "openalex",
          endpoint: listEndpoint,
          httpStatus: listAttempt.httpStatus,
          returned: 0,
          outcome: "unavailable",
          retryCount: listAttempt.retryCount,
          retryAfter: listAttempt.retryAfter,
          errorCategory: httpCategory(listAttempt.httpStatus),
          note: `OpenAlex list query returned HTTP ${listAttempt.httpStatus}.`,
        },
        entries: [],
      };
    }

    try {
      const payload = await listAttempt.response.json() as { results?: Record<string, unknown>[] };
      const rows = Array.isArray(payload.results) ? payload.results : [];
      const edgeDir = direction === "references" ? "reference" : "citation";
      const entries = rows
        .map(row => parseOpenAlexWork(row, edgeDir))
        .filter((item): item is CitationEntry => item !== null)
        .slice(0, limit);
      return {
        outcome: {
          direction,
          source: "openalex",
          endpoint: listEndpoint,
          httpStatus: listAttempt.httpStatus,
          returned: entries.length,
          outcome: entries.length > 0 ? "succeeded" : "empty",
          retryCount: listAttempt.retryCount,
          retryAfter: null,
          errorCategory: null,
          note: null,
        },
        entries,
      };
    } catch (error) {
      return {
        outcome: {
          direction,
          source: "openalex",
          endpoint: listEndpoint,
          httpStatus: listAttempt.httpStatus,
          returned: 0,
          outcome: "unavailable",
          retryCount: listAttempt.retryCount,
          retryAfter: null,
          errorCategory: "parse_error",
          note: error instanceof Error ? error.message : String(error),
        },
        entries: [],
      };
    }
  }

  private async fetchOpenCitationsForward(
    doi: string,
    limit: number,
    timeoutMs: number,
    maxRetries: number,
    ua: string,
  ): Promise<{ outcome: CitationSourceOutcome; entries: CitationEntry[] }> {
    const endpoint = `https://opencitations.net/index/api/v2/citations/doi:${encodeURIComponent(doi)}`;
    const attempt = await this.fetchWithDiscipline("opencitations", endpoint, {
      "User-Agent": ua,
      Accept: "application/json",
    }, timeoutMs, maxRetries);

    if (attempt.failureOutcome || !attempt.response) {
      return {
        outcome: {
          direction: "citations",
          source: "opencitations",
          endpoint,
          httpStatus: attempt.httpStatus,
          returned: 0,
          outcome: attempt.failureOutcome ?? "unavailable",
          retryCount: attempt.retryCount,
          retryAfter: attempt.retryAfter,
          errorCategory: attempt.errorCategory,
          note: attempt.note,
        },
        entries: [],
      };
    }

    if (attempt.httpStatus === 404) {
      return {
        outcome: {
          direction: "citations",
          source: "opencitations",
          endpoint,
          httpStatus: 404,
          returned: 0,
          outcome: "empty",
          retryCount: attempt.retryCount,
          retryAfter: null,
          errorCategory: null,
          note: "DOI not indexed in OpenCitations.",
        },
        entries: [],
      };
    }

    if (!attempt.response.ok) {
      return {
        outcome: {
          direction: "citations",
          source: "opencitations",
          endpoint,
          httpStatus: attempt.httpStatus,
          returned: 0,
          outcome: "unavailable",
          retryCount: attempt.retryCount,
          retryAfter: attempt.retryAfter,
          errorCategory: httpCategory(attempt.httpStatus),
          note: `OpenCitations returned HTTP ${attempt.httpStatus}.`,
        },
        entries: [],
      };
    }

    try {
      const payload = await attempt.response.json() as unknown;
      const rows = Array.isArray(payload) ? (payload as Record<string, unknown>[]) : [];
      const entries = rows
        .map(parseOpenCitationsRow)
        .filter((item): item is CitationEntry => item !== null)
        .slice(0, limit);
      return {
        outcome: {
          direction: "citations",
          source: "opencitations",
          endpoint,
          httpStatus: attempt.httpStatus,
          returned: entries.length,
          outcome: entries.length > 0 ? "succeeded" : "empty",
          retryCount: attempt.retryCount,
          retryAfter: null,
          errorCategory: null,
          note: entries.length > 0 ? "OpenCitations returns citing DOIs; enrich metadata with literature_resolve as needed." : null,
        },
        entries,
      };
    } catch (error) {
      return {
        outcome: {
          direction: "citations",
          source: "opencitations",
          endpoint,
          httpStatus: attempt.httpStatus,
          returned: 0,
          outcome: "unavailable",
          retryCount: attempt.retryCount,
          retryAfter: null,
          errorCategory: "parse_error",
          note: error instanceof Error ? error.message : String(error),
        },
        entries: [],
      };
    }
  }

  private async extractLocalPdfReferences(
    pdfPath: string,
    limit: number,
  ): Promise<{ outcome: CitationSourceOutcome; entries: CitationEntry[] }> {
    const resolved = path.resolve(pdfPath);
    try {
      const buffer = await fs.readFile(resolved);
      if (!validatePdfBytes(buffer)) {
        return {
          outcome: {
            direction: "references",
            source: "pdf",
            endpoint: resolved,
            httpStatus: null,
            returned: 0,
            outcome: "unavailable",
            retryCount: 0,
            retryAfter: null,
            errorCategory: "invalid_pdf",
            note: "Local file failed %PDF- / %%EOF integrity check.",
          },
          entries: [],
        };
      }
      const extracted = extractPdfTextAndMetadata(buffer);
      const entries = extractReferencesFromPdfPages(extracted.pages, limit);
      return {
        outcome: {
          direction: "references",
          source: "pdf",
          endpoint: resolved,
          httpStatus: null,
          returned: entries.length,
          outcome: entries.length > 0 ? "succeeded" : "empty",
          retryCount: 0,
          retryAfter: null,
          errorCategory: null,
          note: entries.length === 0 ? "No structured References section detected in extractable PDF text." : null,
        },
        entries,
      };
    } catch (error) {
      return {
        outcome: {
          direction: "references",
          source: "pdf",
          endpoint: resolved,
          httpStatus: null,
          returned: 0,
          outcome: "unavailable",
          retryCount: 0,
          retryAfter: null,
          errorCategory: "io_error",
          note: error instanceof Error ? error.message : String(error),
        },
        entries: [],
      };
    }
  }

  async lookup(command: CitationsLookupCommand): Promise<LiteratureCitationsResult> {
    const direction: CitationDirection = command.direction ?? "both";
    const limitPerSeed = Math.max(1, Math.min(command.limitPerSeed ?? 50, 200));
    const timeoutMs = Math.max(1000, Math.min(command.timeoutMs ?? 20_000, 120_000));
    const maxRetries = Math.max(0, Math.min(command.maxRetries ?? 1, 4));
    const mailto = command.mailto ?? this.defaultMailto;
    const ua = `DashBearLiterature/0.1.1 (mailto:${mailto})`;
    const requestedSources = command.sources && command.sources.length > 0 ? command.sources : null;

    const backwardSources = requestedSources
      ? requestedSources.filter(s => s !== "opencitations")
      : [...DEFAULT_BACKWARD_SOURCES];
    const forwardSources = requestedSources
      ? requestedSources.filter(s => s === "semanticscholar" || s === "openalex" || s === "opencitations")
      : [...DEFAULT_FORWARD_SOURCES];

    const seedResults: CitationSeedResult[] = [];
    const seedSelfKeys = new Set<string>();
    let openAlexExhaustedToday = false;
    let failedSourceChecks = 0;

    for (let seedIndex = 0; seedIndex < command.seeds.length; seedIndex += 1) {
      const seed = command.seeds[seedIndex]!;
      const doi = normalizeDoi(seed.doi);
      const arxivParsed = parseArxivId(seed.arxivId);
      const pdfPath = seed.pdfPath ? path.resolve(seed.pdfPath) : null;
      const seedLabel = asNonEmptyString(seed.key)
        ?? asNonEmptyString(seed.title)
        ?? doi
        ?? arxivParsed?.normalized
        ?? (pdfPath ? path.basename(pdfPath) : `seed-${seedIndex + 1}`);

      if (doi) seedSelfKeys.add(`doi:${doi}`);
      if (arxivParsed) seedSelfKeys.add(`arxiv:${arxivParsed.base}`);
      const normSeedTitle = normalizeTitle(seed.title);
      if (normSeedTitle.length >= 6) seedSelfKeys.add(`title:${normSeedTitle}`);

      const sourceOutcomes: CitationSourceOutcome[] = [];
      const rawRefs: CitationEntry[] = [];
      const rawCites: CitationEntry[] = [];
      const s2Id = doi ? `DOI:${doi}` : (arxivParsed ? `ARXIV:${arxivParsed.base}` : null);

      const recordOutcome = (outcome: CitationSourceOutcome): void => {
        sourceOutcomes.push(outcome);
        if (outcome.outcome === "rate_limited" || outcome.outcome === "timeout" || outcome.outcome === "unavailable") {
          failedSourceChecks += 1;
        }
        if (outcome.source === "openalex" && outcome.errorCategory === "daily_budget_exhausted") {
          openAlexExhaustedToday = true;
        }
      };

      // Backward references
      if (direction === "both" || direction === "references") {
        let onlineRefsFound = 0;
        for (const source of backwardSources) {
          if (source === "crossref") {
            if (!doi) continue;
            const res = await this.fetchCrossrefReferences(doi, limitPerSeed, timeoutMs, maxRetries, mailto, ua);
            recordOutcome(res.outcome);
            rawRefs.push(...res.entries);
            onlineRefsFound += res.entries.length;
          } else if (source === "semanticscholar") {
            if (!s2Id) continue;
            const res = await this.fetchSemanticScholar(s2Id, "references", limitPerSeed, timeoutMs, maxRetries, ua);
            recordOutcome(res.outcome);
            rawRefs.push(...res.entries);
            onlineRefsFound += res.entries.length;
          } else if (source === "openalex") {
            if (!doi) continue;
            if (openAlexExhaustedToday) {
              recordOutcome({
                direction: "references",
                source: "openalex",
                endpoint: `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}`,
                httpStatus: 429,
                returned: 0,
                outcome: "rate_limited",
                retryCount: 0,
                retryAfter: null,
                errorCategory: "daily_budget_exhausted",
                note: "Skipped OpenAlex for this seed because daily budget was already exhausted earlier in this call.",
                recoverableToday: false,
              });
              continue;
            }
            const res = await this.fetchOpenAlex(doi, "references", limitPerSeed, timeoutMs, maxRetries, mailto, ua);
            recordOutcome(res.outcome);
            rawRefs.push(...res.entries);
            onlineRefsFound += res.entries.length;
          } else if (source === "pdf") {
            if (!pdfPath) continue;
            // 若显式要求 pdf，或未提供 DOI/arXiv，或线上源未取回任何参考文献，则执行本地 PDF 引文提取
            const shouldReadPdf = Boolean(requestedSources?.includes("pdf")) || (!doi && !arxivParsed) || onlineRefsFound === 0;
            if (!shouldReadPdf) continue;
            const res = await this.extractLocalPdfReferences(pdfPath, limitPerSeed);
            recordOutcome(res.outcome);
            rawRefs.push(...res.entries);
          }
        }
      }

      // Forward citations
      if (direction === "both" || direction === "citations") {
        for (const source of forwardSources) {
          if (source === "semanticscholar") {
            if (!s2Id) continue;
            const res = await this.fetchSemanticScholar(s2Id, "citations", limitPerSeed, timeoutMs, maxRetries, ua);
            recordOutcome(res.outcome);
            rawCites.push(...res.entries);
          } else if (source === "openalex") {
            if (!doi) continue;
            if (openAlexExhaustedToday) {
              recordOutcome({
                direction: "citations",
                source: "openalex",
                endpoint: `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}`,
                httpStatus: 429,
                returned: 0,
                outcome: "rate_limited",
                retryCount: 0,
                retryAfter: null,
                errorCategory: "daily_budget_exhausted",
                note: "Skipped OpenAlex for this seed because daily budget was already exhausted earlier in this call.",
                recoverableToday: false,
              });
              continue;
            }
            const res = await this.fetchOpenAlex(doi, "citations", limitPerSeed, timeoutMs, maxRetries, mailto, ua);
            recordOutcome(res.outcome);
            rawCites.push(...res.entries);
          } else if (source === "opencitations") {
            if (!doi) continue;
            const res = await this.fetchOpenCitationsForward(doi, limitPerSeed, timeoutMs, maxRetries, ua);
            recordOutcome(res.outcome);
            rawCites.push(...res.entries);
          }
        }
      }

      const references = deduplicateEntries(rawRefs, limitPerSeed);
      const citations = deduplicateEntries(rawCites, limitPerSeed);
      seedResults.push({
        seedIndex,
        seedLabel,
        normalizedIdentifiers: {
          doi,
          arxivId: arxivParsed?.normalized ?? null,
          arxivBaseId: arxivParsed?.base ?? null,
          pdfPath,
        },
        sourceOutcomes,
        references,
        citations,
        counts: {
          references: references.length,
          citations: citations.length,
        },
      });
    }

    // 跨锚点共引与去重聚合
    const coMap = new Map<string, {
      entry: CoCitationEntry;
      seedSet: Set<string>;
      refSeedSet: Set<string>;
      citeSeedSet: Set<string>;
      linkSet: Set<string>;
      sourceSet: Set<CitationSource>;
    }>();
    let skippedSelfLinks = 0;

    for (const seedResult of seedResults) {
      const combined = [...seedResult.references, ...seedResult.citations];
      for (const item of combined) {
        const key = entryIdentityKey(item);
        if (!key) continue;
        if (seedSelfKeys.has(key)) {
          skippedSelfLinks += 1;
          continue;
        }
        let bucket = coMap.get(key);
        if (!bucket) {
          bucket = {
            entry: {
              canonicalKey: key,
              title: item.title,
              authors: [...item.authors],
              year: item.year,
              venue: item.venue,
              doi: item.doi,
              arxivId: item.arxivId,
              url: item.url,
              citationCount: item.citationCount,
              unstructured: item.unstructured,
              seedCount: 0,
              referenceSeedCount: 0,
              citationSeedCount: 0,
              linkedSeeds: [],
              sources: [],
            },
            seedSet: new Set(),
            refSeedSet: new Set(),
            citeSeedSet: new Set(),
            linkSet: new Set(),
            sourceSet: new Set(),
          };
          coMap.set(key, bucket);
        } else {
          // 补全更丰富的元数据
          const e = bucket.entry;
          e.title = e.title ?? item.title;
          if (e.authors.length === 0 && item.authors.length > 0) e.authors = [...item.authors];
          e.year = e.year ?? item.year;
          e.venue = e.venue ?? item.venue;
          e.doi = e.doi ?? item.doi;
          e.arxivId = e.arxivId ?? item.arxivId;
          e.url = e.url ?? item.url;
          if (item.citationCount !== null && (e.citationCount === null || item.citationCount > e.citationCount)) {
            e.citationCount = item.citationCount;
          }
          e.unstructured = e.unstructured ?? item.unstructured;
        }

        bucket.seedSet.add(seedResult.seedLabel);
        if (item.direction === "reference") bucket.refSeedSet.add(seedResult.seedLabel);
        else bucket.citeSeedSet.add(seedResult.seedLabel);
        const linkKey = `${seedResult.seedLabel}::${item.direction}`;
        if (!bucket.linkSet.has(linkKey)) {
          bucket.linkSet.add(linkKey);
          bucket.entry.linkedSeeds.push({ seedLabel: seedResult.seedLabel, direction: item.direction });
        }
        bucket.sourceSet.add(item.source);
      }
    }

    const coCitations: CoCitationEntry[] = [...coMap.values()]
      .map(bucket => ({
        ...bucket.entry,
        seedCount: bucket.seedSet.size,
        referenceSeedCount: bucket.refSeedSet.size,
        citationSeedCount: bucket.citeSeedSet.size,
        sources: [...bucket.sourceSet],
      }))
      .sort((a, b) => {
        if (b.seedCount !== a.seedCount) return b.seedCount - a.seedCount;
        const aCites = a.citationCount ?? -1;
        const bCites = b.citationCount ?? -1;
        if (bCites !== aCites) return bCites - aCites;
        const aYear = a.year ?? 0;
        const bYear = b.year ?? 0;
        if (bYear !== aYear) return bYear - aYear;
        return a.canonicalKey.localeCompare(b.canonicalKey);
      });

    const totalReferences = seedResults.reduce((sum, s) => sum + s.counts.references, 0);
    const totalCitations = seedResults.reduce((sum, s) => sum + s.counts.citations, 0);

    return {
      direction,
      seedCount: seedResults.length,
      seedResults,
      coCitations,
      summary: {
        totalReferences,
        totalCitations,
        uniqueCandidates: coCitations.length,
        multiSeedCandidates: coCitations.filter(item => item.seedCount >= 2).length,
        skippedSelfLinks,
        failedSourceChecks,
      },
    };
  }
}
