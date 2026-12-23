import { httpCategory, type ErrorCategory } from "../domain/literature-gap.js";
import {
  extractFirstAuthorSurname,
  normalizeDoi,
  normalizePmid,
  normalizeTitle,
  parseArxivId,
  type LiteratureSource,
  type ResolveCandidate,
  type ResolveCheckedSource,
  type ResolveLiteratureResult,
  type SearchLiteratureResult,
  type SearchOutcomeStatus,
  type SourceOutcome,
} from "../domain/literature.js";
import { crossrefMailto } from "./env.js";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export type SleepLike = (ms: number) => Promise<void>;
export type NowLike = () => number;

export interface LiteratureSourcesRuntime {
  fetchFn?: FetchLike;
  sleepFn?: SleepLike;
  nowFn?: NowLike;
  arxivMinIntervalMs?: number;
  crossrefMailto?: string;
  semanticScholarApiKey?: string;
}

export interface SearchLiteratureCommand {
  source: LiteratureSource;
  query: string;
  limit?: number;
  offset?: number;
  dateFrom?: number;
  dateTo?: number;
  timeoutMs?: number;
  maxRetries?: number;
  mailto?: string;
  compact?: boolean;
  includeReferences?: boolean;
}

export interface ResolveLiteratureCommand {
  /** 自动补录遇限流立即降级，独立取证保留默认重试。 */
  maxRetries?: 0 | 1;
  doi?: string;
  pmid?: string;
  arxivId?: string;
  title?: string;
  firstAuthor?: string;
  year?: number;
  timeoutMs?: number;
  mailto?: string;
  includeRaw?: boolean;
}

const CS_HARDWARE_QUERY_RE = /\b(?:fpga|tcam|asic|verilog|vhdl|packet\s+classification|smartnic|dpu|p4|openflow|rdma|dram|sram|cache|compiler|risc-?v|microarchitecture|router|ethernet|quic|blockchain|classbench)\b/i;

function recommendedFallbacksFor(source: LiteratureSource): LiteratureSource[] {
  switch (source) {
    case "openalex":
      return ["crossref", "arxiv", "semanticscholar"];
    case "semanticscholar":
      return ["crossref", "openalex", "arxiv"];
    case "crossref":
      return ["openalex", "arxiv", "semanticscholar"];
    case "arxiv":
      return ["crossref", "openalex", "semanticscholar"];
    case "pubmed":
      return ["crossref", "openalex"];
  }
}

function coverageHintFor(
  source: LiteratureSource,
  query: string,
  outcome: SearchOutcomeStatus,
  totalHits: number | null,
): string | null {
  if (source === "pubmed" && CS_HARDWARE_QUERY_RE.test(query)) {
    return "PubMed 聚焦生物医学与生命科学，当前检索词包含计算机/硬件/网络术语，结果极易发生词义碰撞，建议改用 crossref / arxiv / openalex / semanticscholar。";
  }
  if (source === "crossref" && outcome === "succeeded" && totalHits !== null && totalHits > 50_000) {
    return "Crossref 命中量过大且不支持 arXiv 风格精确短语语义，建议追加领域限定词（如 FPGA / hardware / venue）或结合 arxiv / openalex 精确检索。";
  }
  return null;
}

function compactCrossrefRecord(item: Record<string, unknown>, includeReferences: boolean): Record<string, unknown> {
  if (includeReferences) return item;
  const { reference, ...rest } = item;
  if (Array.isArray(reference)) {
    return { ...rest, reference_count: reference.length };
  }
  return rest;
}

function compactOpenAlexRecord(item: Record<string, unknown>, includeReferences: boolean): Record<string, unknown> {
  if (includeReferences) return item;
  const {
    referenced_works,
    related_works,
    counts_by_year,
    grants,
    ...rest
  } = item;
  if (Array.isArray(referenced_works) && rest.referenced_works_count === undefined) {
    return { ...rest, referenced_works_count: referenced_works.length };
  }
  return rest;
}

function extractMainTitleNormalized(rawTitle: string | null | undefined): string {
  if (!rawTitle) return "";
  const primary = rawTitle.split(/[:\uFF1A]|\s+[-–—]\s+/)[0] ?? rawTitle;
  return normalizeTitle(primary);
}

function isTruncatedOrSubtitleTitleMatch(queryTitle: string, candidateTitle: string | null): boolean {
  if (!candidateTitle) return false;
  const qNorm = normalizeTitle(queryTitle);
  const cNorm = normalizeTitle(candidateTitle);
  if (!qNorm || !cNorm) return false;
  const qMain = extractMainTitleNormalized(queryTitle);
  const cMain = extractMainTitleNormalized(candidateTitle);
  if (qMain.length >= 4 && cMain.length >= 4 && qMain === cMain) return true;
  const [shorter, longer] = qNorm.length <= cNorm.length ? [qNorm, cNorm] : [cNorm, qNorm];
  if (shorter.length >= 6 && longer.startsWith(`${shorter} `)) return true;
  return false;
}

const defaultSleep: SleepLike = ms => new Promise(resolve => setTimeout(resolve, ms));

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

function stripTags(xml: string): string {
  return decodeXmlEntities(xml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
}

function firstTagText(xml: string, tagName: string): string | null {
  const regex = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, "i");
  const match = regex.exec(xml);
  if (!match) return null;
  const text = stripTags(match[1]!);
  return text.length > 0 ? text : null;
}

function allTagBlocks(xml: string, tagName: string): string[] {
  const regex = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, "gi");
  const blocks: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml)) !== null) {
    blocks.push(match[1]!);
  }
  return blocks;
}

export function parsePubMedArticlesXml(xml: string): Record<string, unknown>[] {
  if (!/<PubmedArticleSet\b/i.test(xml)) {
    throw new Error("Malformed PubMed XML: missing <PubmedArticleSet>");
  }
  const articles = allTagBlocks(xml, "PubmedArticle");
  return articles.map(article => {
    const pmid = firstTagText(article, "PMID");
    const title = firstTagText(article, "ArticleTitle");
    const journal = firstTagText(article, "Title") ?? firstTagText(article, "ISOAbbreviation");
    const pubDateBlock = firstTagText(article, "PubDate");
    const yearMatch = pubDateBlock ? /\b(1\d{3}|2\d{3})\b/.exec(pubDateBlock) : null;
    const year = yearMatch ? Number(yearMatch[1]) : null;
    const volume = firstTagText(article, "Volume");
    const issue = firstTagText(article, "Issue");
    const pages = firstTagText(article, "MedlinePgn");
    const abstractParts = allTagBlocks(article, "AbstractText").map(stripTags).filter(Boolean);
    const abstract = abstractParts.length > 0 ? abstractParts.join(" ") : null;

    const authors = allTagBlocks(article, "Author")
      .map(block => {
        const collective = firstTagText(block, "CollectiveName");
        if (collective) return collective;
        const fore = firstTagText(block, "ForeName");
        const last = firstTagText(block, "LastName");
        const initials = firstTagText(block, "Initials");
        if (fore && last) return `${fore} ${last}`;
        if (last && initials) return `${initials} ${last}`;
        return last ?? fore;
      })
      .filter((name): name is string => Boolean(name));

    const doiMatch = /<ArticleId\s+IdType=["']doi["'][^>]*>([\s\S]*?)<\/ArticleId>/i.exec(article);
    const pmcMatch = /<ArticleId\s+IdType=["']pmc["'][^>]*>([\s\S]*?)<\/ArticleId>/i.exec(article);
    const doi = doiMatch ? stripTags(doiMatch[1]!) : null;
    const pmcid = pmcMatch ? stripTags(pmcMatch[1]!) : null;

    const meshTerms = allTagBlocks(article, "MeshHeading")
      .map(block => firstTagText(block, "DescriptorName"))
      .filter((term): term is string => Boolean(term));
    const keywords = allTagBlocks(article, "Keyword").map(stripTags).filter(Boolean);

    return {
      pmid,
      pmcid,
      doi,
      title,
      authors,
      year,
      journal,
      volume,
      issue,
      pages,
      abstract,
      meshTerms,
      keywords,
      url: pmid ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` : null,
    };
  });
}

export function parseArxivAtomXml(xml: string): { totalHits: number | null; records: Record<string, unknown>[] } {
  if (!/<feed\b/i.test(xml)) {
    throw new Error("Malformed arXiv Atom XML: missing <feed>");
  }
  const totalText = firstTagText(xml, "opensearch:totalResults");
  const totalHits = totalText !== null && /^\d+$/.test(totalText) ? Number(totalText) : null;
  const entries = allTagBlocks(xml, "entry");
  const records = entries
    .map(entry => {
      const idUrl = firstTagText(entry, "id");
      const parsedId = parseArxivId(idUrl);
      const title = firstTagText(entry, "title");
      const summary = firstTagText(entry, "summary");
      const published = firstTagText(entry, "published");
      const updated = firstTagText(entry, "updated");
      const doi = firstTagText(entry, "arxiv:doi");
      const journalRef = firstTagText(entry, "arxiv:journal_ref");
      const authors = allTagBlocks(entry, "author")
        .map(block => firstTagText(block, "name"))
        .filter((name): name is string => Boolean(name));
      const categories: string[] = [];
      const catRegex = /<category\b[^>]*term=["']([^"']+)["'][^>]*\/?>/gi;
      let catMatch: RegExpExecArray | null;
      while ((catMatch = catRegex.exec(entry)) !== null) {
        categories.push(decodeXmlEntities(catMatch[1]!));
      }
      const pdfLinkMatch = /<link\b[^>]*type=["']application\/pdf["'][^>]*href=["']([^"']+)["'][^>]*\/?>/i.exec(entry)
        ?? /<link\b[^>]*href=["']([^"']+)["'][^>]*type=["']application\/pdf["'][^>]*\/?>/i.exec(entry);
      const pdfUrl = pdfLinkMatch ? decodeXmlEntities(pdfLinkMatch[1]!) : (parsedId ? `https://arxiv.org/pdf/${parsedId.normalized}.pdf` : null);
      if (!title && !parsedId) return null;
      return {
        id: idUrl,
        arxiv_id: parsedId?.normalized ?? null,
        title,
        authors,
        summary,
        published,
        updated,
        doi,
        journal_ref: journalRef,
        categories,
        pdf_url: pdfUrl,
        url: idUrl,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
  return { totalHits, records };
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const seconds = Number(headerValue.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 15_000);
  }
  const timestamp = Date.parse(headerValue);
  if (!Number.isNaN(timestamp)) {
    return Math.min(Math.max(0, timestamp - Date.now()), 15_000);
  }
  return null;
}

function isAbortError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "AbortError" || error.name === "TimeoutError" || /timed? ?out/i.test(error.message);
}

interface HttpFetchResult {
  response: Response | null;
  httpStatus: number | null;
  retryCount: number;
  retryAfter: string | null;
  failureOutcome: Exclude<SearchOutcomeStatus, "succeeded" | "empty"> | null;
  errorCategory: ErrorCategory | null;
  note: string | null;
}

export class LiteratureSourceClient {
  private readonly fetchFn: FetchLike;
  private readonly sleepFn: SleepLike;
  private readonly nowFn: NowLike;
  private readonly arxivMinIntervalMs: number;
  private readonly defaultMailto: string;
  private readonly semanticScholarApiKey: string | undefined;
  private lastArxivRequestMs = 0;

  constructor(runtime: LiteratureSourcesRuntime = {}) {
    this.fetchFn = runtime.fetchFn ?? ((input, init) => fetch(input, init));
    this.sleepFn = runtime.sleepFn ?? defaultSleep;
    this.nowFn = runtime.nowFn ?? (() => Date.now());
    this.arxivMinIntervalMs = runtime.arxivMinIntervalMs ?? 3000;
    this.defaultMailto = runtime.crossrefMailto ?? crossrefMailto() ?? "research@dashbear-literature.local";
    this.semanticScholarApiKey = runtime.semanticScholarApiKey ?? process.env.SEMANTIC_SCHOLAR_API_KEY;
  }

  private async enforceArxivThrottle(): Promise<void> {
    if (this.lastArxivRequestMs > 0) {
      const elapsed = this.nowFn() - this.lastArxivRequestMs;
      if (elapsed < this.arxivMinIntervalMs) {
        await this.sleepFn(this.arxivMinIntervalMs - elapsed);
      }
    }
    this.lastArxivRequestMs = this.nowFn();
  }

  private async fetchWithDiscipline(
    source: string,
    url: string,
    headers: Record<string, string>,
    timeoutMs: number,
    maxRetries: number,
  ): Promise<HttpFetchResult> {
    let retryCount = 0;
    let lastStatus: number | null = null;
    let lastRetryAfter: string | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (source === "arxiv") {
        await this.enforceArxivThrottle();
      }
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
          // OpenAlex 预算耗尽（X-RateLimit-Remaining: 0）要到 UTC 零点才恢复，进程内重试注定失败。
          const remaining = response.headers.get("x-ratelimit-remaining");
          if (source === "openalex" && remaining !== null && remaining.trim() === "0") {
            return {
              response: null,
              httpStatus: 429,
              retryCount,
              retryAfter: lastRetryAfter,
              failureOutcome: "rate_limited",
              errorCategory: "daily_budget_exhausted",
              note: "OpenAlex daily rate limit budget exhausted (X-RateLimit-Remaining: 0); not recoverable today until UTC midnight—do not retry, switch to Crossref/arXiv/Semantic Scholar.",
            };
          }
          if (attempt < maxRetries) {
            retryCount += 1;
            const delay = parseRetryAfterMs(lastRetryAfter) ?? Math.min(1000 * (2 ** attempt), 8000);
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
            await this.sleepFn(Math.min(500 * (2 ** attempt), 4000));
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
          await this.sleepFn(Math.min(500 * (2 ** attempt), 4000));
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

  async search(command: SearchLiteratureCommand): Promise<SearchLiteratureResult> {
    const startedAt = new Date(this.nowFn()).toISOString();
    const limit = Math.max(1, Math.min(command.limit ?? 20, 100));
    const offset = Math.max(0, command.offset ?? 0);
    const timeoutMs = Math.max(1000, Math.min(command.timeoutMs ?? 20_000, 120_000));
    const maxRetries = Math.max(0, Math.min(command.maxRetries ?? 2, 4));
    const mailto = command.mailto ?? this.defaultMailto;
    const compact = command.compact ?? true;
    const includeReferences = command.includeReferences ?? !compact;
    const ua = `DashBearLiterature/0.1.1 (mailto:${mailto})`;

    const finish = (
      endpoint: string,
      partial: Omit<SourceOutcome, "source" | "endpoint" | "startedAt" | "finishedAt" | "requested">,
      records: Record<string, unknown>[],
    ): SearchLiteratureResult => {
      const isFailure = partial.outcome === "rate_limited"
        || partial.outcome === "timeout"
        || partial.outcome === "unavailable";
      const recoverableToday = partial.errorCategory === "daily_budget_exhausted" ? false : undefined;
      const recommendedFallbackSources = isFailure ? recommendedFallbacksFor(command.source) : undefined;
      const coverageHint = coverageHintFor(command.source, command.query, partial.outcome, partial.totalHits);
      return {
        sourceOutcome: {
          source: command.source,
          endpoint,
          startedAt,
          finishedAt: new Date(this.nowFn()).toISOString(),
          requested: limit,
          ...partial,
          ...(recoverableToday === undefined ? {} : { recoverableToday }),
          ...(recommendedFallbackSources ? { recommendedFallbackSources } : {}),
          ...(coverageHint ? { coverageHint } : {}),
        },
        records,
      };
    };

    if (command.source === "pubmed") {
      const termParts = [command.query.trim()];
      if (command.dateFrom !== undefined || command.dateTo !== undefined) {
        const minYear = command.dateFrom ?? 1800;
        const maxYear = command.dateTo ?? 2100;
        termParts.push(`(${minYear}:${maxYear}[dp])`);
      }
      const esearchUrl = new URL("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi");
      esearchUrl.searchParams.set("db", "pubmed");
      esearchUrl.searchParams.set("term", termParts.join(" AND "));
      esearchUrl.searchParams.set("retmax", String(limit));
      esearchUrl.searchParams.set("retstart", String(offset));
      esearchUrl.searchParams.set("usehistory", "y");
      esearchUrl.searchParams.set("retmode", "json");
      const endpoint = "esearch.fcgi + efetch.fcgi";

      const searchHttp = await this.fetchWithDiscipline("pubmed", esearchUrl.toString(), { "User-Agent": ua }, timeoutMs, maxRetries);
      if (searchHttp.failureOutcome || !searchHttp.response) {
        return finish(endpoint, {
          httpStatus: searchHttp.httpStatus,
          returned: 0,
          totalHits: null,
          outcome: searchHttp.failureOutcome ?? "unavailable",
          retryCount: searchHttp.retryCount,
          retryAfter: searchHttp.retryAfter,
          errorCategory: searchHttp.errorCategory,
          note: searchHttp.note,
        }, []);
      }
      if (!searchHttp.response.ok) {
        return finish(endpoint, {
          httpStatus: searchHttp.httpStatus,
          returned: 0,
          totalHits: null,
          outcome: "unavailable",
          retryCount: searchHttp.retryCount,
          retryAfter: searchHttp.retryAfter,
          errorCategory: httpCategory(searchHttp.httpStatus),
          note: `PubMed esearch returned HTTP ${searchHttp.httpStatus}.`,
        }, []);
      }

      let esearchJson: Record<string, unknown>;
      try {
        const parsed = await searchHttp.response.json() as Record<string, unknown>;
        if (!parsed || typeof parsed !== "object" || typeof parsed.esearchresult !== "object" || parsed.esearchresult === null) {
          throw new Error("Missing esearchresult field");
        }
        esearchJson = parsed.esearchresult as Record<string, unknown>;
      } catch (error) {
        return finish(endpoint, {
          httpStatus: searchHttp.httpStatus,
          returned: 0,
          totalHits: null,
          outcome: "unavailable",
          retryCount: searchHttp.retryCount,
          retryAfter: searchHttp.retryAfter,
          errorCategory: "malformed_response",
          note: `Malformed PubMed esearch JSON: ${error instanceof Error ? error.message : String(error)}`,
        }, []);
      }

      const idList = Array.isArray(esearchJson.idlist) ? esearchJson.idlist.map(String) : [];
      const totalHits = esearchJson.count !== undefined && /^\d+$/.test(String(esearchJson.count))
        ? Number(esearchJson.count)
        : idList.length;
      if (idList.length === 0) {
        return finish(endpoint, {
          httpStatus: searchHttp.httpStatus,
          returned: 0,
          totalHits,
          outcome: "empty",
          retryCount: searchHttp.retryCount,
          retryAfter: null,
          errorCategory: null,
          note: "PubMed esearch returned zero matching records.",
        }, []);
      }

      const efetchUrl = new URL("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi");
      efetchUrl.searchParams.set("db", "pubmed");
      efetchUrl.searchParams.set("retmode", "xml");
      if (typeof esearchJson.webenv === "string" && typeof esearchJson.querykey === "string") {
        efetchUrl.searchParams.set("WebEnv", esearchJson.webenv);
        efetchUrl.searchParams.set("query_key", esearchJson.querykey);
        efetchUrl.searchParams.set("retstart", String(offset));
        efetchUrl.searchParams.set("retmax", String(limit));
      } else {
        efetchUrl.searchParams.set("id", idList.join(","));
      }

      const fetchHttp = await this.fetchWithDiscipline("pubmed", efetchUrl.toString(), { "User-Agent": ua }, timeoutMs, maxRetries);
      if (fetchHttp.failureOutcome || !fetchHttp.response || !fetchHttp.response.ok) {
        return finish(endpoint, {
          httpStatus: fetchHttp.httpStatus,
          returned: 0,
          totalHits,
          outcome: fetchHttp.failureOutcome ?? "unavailable",
          retryCount: searchHttp.retryCount + fetchHttp.retryCount,
          retryAfter: fetchHttp.retryAfter,
          errorCategory: fetchHttp.errorCategory ?? httpCategory(fetchHttp.httpStatus),
          note: fetchHttp.note ?? `PubMed efetch failed with HTTP ${fetchHttp.httpStatus}.`,
        }, []);
      }
      try {
        const xml = await fetchHttp.response.text();
        const records = parsePubMedArticlesXml(xml);
        return finish(endpoint, {
          httpStatus: fetchHttp.httpStatus,
          returned: records.length,
          totalHits,
          outcome: records.length > 0 ? "succeeded" : "empty",
          retryCount: searchHttp.retryCount + fetchHttp.retryCount,
          retryAfter: null,
          errorCategory: null,
          note: null,
        }, records);
      } catch (error) {
        return finish(endpoint, {
          httpStatus: fetchHttp.httpStatus,
          returned: 0,
          totalHits,
          outcome: "unavailable",
          retryCount: searchHttp.retryCount + fetchHttp.retryCount,
          retryAfter: null,
          errorCategory: "malformed_response",
          note: error instanceof Error ? error.message : String(error),
        }, []);
      }
    }

    if (command.source === "arxiv") {
      const query = /\b(?:all|ti|au|abs|cat|co|jr|rn):/i.test(command.query)
        ? command.query.trim()
        : `all:${command.query.trim()}`;
      const url = new URL("https://export.arxiv.org/api/query");
      url.searchParams.set("search_query", query);
      url.searchParams.set("start", String(offset));
      url.searchParams.set("max_results", String(limit));
      const endpoint = "export.arxiv.org/api/query";

      const http = await this.fetchWithDiscipline("arxiv", url.toString(), { "User-Agent": ua }, timeoutMs, maxRetries);
      if (http.failureOutcome || !http.response || !http.response.ok) {
        return finish(endpoint, {
          httpStatus: http.httpStatus,
          returned: 0,
          totalHits: null,
          outcome: http.failureOutcome ?? "unavailable",
          retryCount: http.retryCount,
          retryAfter: http.retryAfter,
          errorCategory: http.errorCategory ?? httpCategory(http.httpStatus),
          note: http.note ?? `arXiv returned HTTP ${http.httpStatus}.`,
        }, []);
      }
      try {
        const xml = await http.response.text();
        const parsed = parseArxivAtomXml(xml);
        return finish(endpoint, {
          httpStatus: http.httpStatus,
          returned: parsed.records.length,
          totalHits: parsed.totalHits,
          outcome: parsed.records.length > 0 ? "succeeded" : "empty",
          retryCount: http.retryCount,
          retryAfter: null,
          errorCategory: null,
          note: null,
        }, parsed.records);
      } catch (error) {
        return finish(endpoint, {
          httpStatus: http.httpStatus,
          returned: 0,
          totalHits: null,
          outcome: "unavailable",
          retryCount: http.retryCount,
          retryAfter: null,
          errorCategory: "malformed_response",
          note: error instanceof Error ? error.message : String(error),
        }, []);
      }
    }

    if (command.source === "crossref") {
      const url = new URL("https://api.crossref.org/works");
      url.searchParams.set("query.bibliographic", command.query.trim());
      url.searchParams.set("rows", String(limit));
      url.searchParams.set("offset", String(offset));
      url.searchParams.set("mailto", mailto);
      const filters: string[] = [];
      if (command.dateFrom !== undefined) filters.push(`from-pub-date:${command.dateFrom}-01-01`);
      if (command.dateTo !== undefined) filters.push(`until-pub-date:${command.dateTo}-12-31`);
      if (filters.length > 0) url.searchParams.set("filter", filters.join(","));
      const endpoint = "api.crossref.org/works";

      const http = await this.fetchWithDiscipline("crossref", url.toString(), { "User-Agent": ua }, timeoutMs, maxRetries);
      if (http.failureOutcome || !http.response || !http.response.ok) {
        return finish(endpoint, {
          httpStatus: http.httpStatus,
          returned: 0,
          totalHits: null,
          outcome: http.failureOutcome ?? "unavailable",
          retryCount: http.retryCount,
          retryAfter: http.retryAfter,
          errorCategory: http.errorCategory ?? httpCategory(http.httpStatus),
          note: http.note ?? `Crossref returned HTTP ${http.httpStatus}.`,
        }, []);
      }
      try {
        const body = await http.response.json() as { message?: { items?: unknown; "total-results"?: unknown } };
        if (!body?.message || !Array.isArray(body.message.items)) {
          throw new Error("Missing message.items array");
        }
        const records = body.message.items
          .filter(
            (item): item is Record<string, unknown> => item !== null && typeof item === "object" && !Array.isArray(item),
          )
          .map(item => compactCrossrefRecord(item, includeReferences));
        const totalHits = typeof body.message["total-results"] === "number" ? body.message["total-results"] : records.length;
        return finish(endpoint, {
          httpStatus: http.httpStatus,
          returned: records.length,
          totalHits,
          outcome: records.length > 0 ? "succeeded" : "empty",
          retryCount: http.retryCount,
          retryAfter: null,
          errorCategory: null,
          note: null,
        }, records);
      } catch (error) {
        return finish(endpoint, {
          httpStatus: http.httpStatus,
          returned: 0,
          totalHits: null,
          outcome: "unavailable",
          retryCount: http.retryCount,
          retryAfter: null,
          errorCategory: "malformed_response",
          note: `Malformed Crossref JSON: ${error instanceof Error ? error.message : String(error)}`,
        }, []);
      }
    }

    if (command.source === "openalex") {
      const url = new URL("https://api.openalex.org/works");
      url.searchParams.set("search", command.query.trim());
      url.searchParams.set("per-page", String(limit));
      url.searchParams.set("page", String(Math.floor(offset / limit) + 1));
      url.searchParams.set("mailto", mailto);
      const filters: string[] = [];
      if (command.dateFrom !== undefined) filters.push(`from_publication_date:${command.dateFrom}-01-01`);
      if (command.dateTo !== undefined) filters.push(`to_publication_date:${command.dateTo}-12-31`);
      if (filters.length > 0) url.searchParams.set("filter", filters.join(","));
      const endpoint = "api.openalex.org/works";

      const http = await this.fetchWithDiscipline("openalex", url.toString(), { "User-Agent": ua }, timeoutMs, maxRetries);
      if (http.failureOutcome || !http.response || !http.response.ok) {
        return finish(endpoint, {
          httpStatus: http.httpStatus,
          returned: 0,
          totalHits: null,
          outcome: http.failureOutcome ?? "unavailable",
          retryCount: http.retryCount,
          retryAfter: http.retryAfter,
          errorCategory: http.errorCategory ?? httpCategory(http.httpStatus),
          note: http.note ?? `OpenAlex returned HTTP ${http.httpStatus}.`,
        }, []);
      }
      try {
        const body = await http.response.json() as { results?: unknown; meta?: { count?: unknown } };
        if (!Array.isArray(body?.results)) {
          throw new Error("Missing results array");
        }
        const records = body.results
          .filter(
            (item): item is Record<string, unknown> => item !== null && typeof item === "object" && !Array.isArray(item),
          )
          .map(item => compactOpenAlexRecord(item, includeReferences));
        const totalHits = typeof body.meta?.count === "number" ? body.meta.count : records.length;
        return finish(endpoint, {
          httpStatus: http.httpStatus,
          returned: records.length,
          totalHits,
          outcome: records.length > 0 ? "succeeded" : "empty",
          retryCount: http.retryCount,
          retryAfter: null,
          errorCategory: null,
          note: null,
        }, records);
      } catch (error) {
        return finish(endpoint, {
          httpStatus: http.httpStatus,
          returned: 0,
          totalHits: null,
          outcome: "unavailable",
          retryCount: http.retryCount,
          retryAfter: null,
          errorCategory: "malformed_response",
          note: `Malformed OpenAlex JSON: ${error instanceof Error ? error.message : String(error)}`,
        }, []);
      }
    }

    // semanticscholar
    const url = new URL("https://api.semanticscholar.org/graph/v1/paper/search");
    url.searchParams.set("query", command.query.trim());
    url.searchParams.set("limit", String(limit));
    url.searchParams.set("offset", String(offset));
    url.searchParams.set(
      "fields",
      "title,authors,year,publicationDate,venue,journal,externalIds,abstract,citationCount,isOpenAccess,openAccessPdf,url,publicationTypes",
    );
    if (command.dateFrom !== undefined || command.dateTo !== undefined) {
      url.searchParams.set("year", `${command.dateFrom ?? ""}-${command.dateTo ?? ""}`);
    }
    const headers: Record<string, string> = { "User-Agent": ua };
    if (this.semanticScholarApiKey) headers["x-api-key"] = this.semanticScholarApiKey;
    const endpoint = "api.semanticscholar.org/graph/v1/paper/search";

    const http = await this.fetchWithDiscipline("semanticscholar", url.toString(), headers, timeoutMs, maxRetries);
    if (http.failureOutcome || !http.response || !http.response.ok) {
      return finish(endpoint, {
        httpStatus: http.httpStatus,
        returned: 0,
        totalHits: null,
        outcome: http.failureOutcome ?? "unavailable",
        retryCount: http.retryCount,
        retryAfter: http.retryAfter,
        errorCategory: http.errorCategory ?? httpCategory(http.httpStatus),
        note: http.note ?? `Semantic Scholar returned HTTP ${http.httpStatus}.`,
      }, []);
    }
    try {
      const body = await http.response.json() as { data?: unknown; total?: unknown };
      if (!Array.isArray(body?.data)) {
        throw new Error("Missing data array");
      }
      const records = body.data.filter(
        (item): item is Record<string, unknown> => item !== null && typeof item === "object" && !Array.isArray(item),
      );
      const totalHits = typeof body.total === "number" ? body.total : records.length;
      return finish(endpoint, {
        httpStatus: http.httpStatus,
        returned: records.length,
        totalHits,
        outcome: records.length > 0 ? "succeeded" : "empty",
        retryCount: http.retryCount,
        retryAfter: null,
        errorCategory: null,
        note: null,
      }, records);
    } catch (error) {
      return finish(endpoint, {
        httpStatus: http.httpStatus,
        returned: 0,
        totalHits: null,
        outcome: "unavailable",
        retryCount: http.retryCount,
        retryAfter: null,
        errorCategory: "malformed_response",
        note: `Malformed Semantic Scholar JSON: ${error instanceof Error ? error.message : String(error)}`,
      }, []);
    }
  }

  async resolve(command: ResolveLiteratureCommand): Promise<ResolveLiteratureResult> {
    const timeoutMs = Math.max(1000, Math.min(command.timeoutMs ?? 15_000, 60_000));
    const mailto = command.mailto ?? this.defaultMailto;
    const includeRaw = command.includeRaw ?? false;
    const ua = `DashBearLiterature/0.1.1 (mailto:${mailto})`;
    const normalizedDoi = normalizeDoi(command.doi);
    const parsedArxiv = parseArxivId(command.arxivId);
    const normalizedPmid = normalizePmid(command.pmid);

    const checkedSources: ResolveCheckedSource[] = [];
    const candidates: ResolveCandidate[] = [];
    let registrationAgency: string | null = null;
    let handleExists: boolean | null = null;
    let cslTitle: string | null = null;

    const baseIdentifiers = {
      doi: normalizedDoi,
      arxivId: parsedArxiv?.normalized ?? null,
      arxivBaseId: parsedArxiv?.base ?? null,
      pmid: normalizedPmid,
    };

    // 1. DOI 分诊：先查 doiRA，再按注册机构决定取证路径；绝不把 Crossref 404 当成论文不存在。
    if (normalizedDoi) {
      const raUrl = `https://doi.org/doiRA/${encodeURIComponent(normalizedDoi)}`;
      const raHttp = await this.fetchWithDiscipline("doiRA", raUrl, { "User-Agent": ua }, timeoutMs, command.maxRetries ?? 1);
      if (raHttp.response && raHttp.response.ok) {
        try {
          const payload = await raHttp.response.json() as Array<{ RA?: unknown; status?: unknown }>;
          const first = Array.isArray(payload) ? payload[0] : undefined;
          if (typeof first?.RA === "string" && first.RA.trim()) {
            registrationAgency = first.RA.trim();
            checkedSources.push({
              source: "doiRA",
              endpoint: raUrl,
              httpStatus: raHttp.httpStatus,
              status: "matched",
              note: `Registration agency: ${registrationAgency}`,
            });
          } else {
            checkedSources.push({
              source: "doiRA",
              endpoint: raUrl,
              httpStatus: raHttp.httpStatus,
              status: "miss",
              note: typeof first?.status === "string" ? first.status : "No RA returned",
            });
          }
        } catch {
          checkedSources.push({
            source: "doiRA",
            endpoint: raUrl,
            httpStatus: raHttp.httpStatus,
            status: "unavailable",
            note: "Malformed doiRA JSON response",
          });
        }
      } else {
        checkedSources.push({
          source: "doiRA",
          endpoint: raUrl,
          httpStatus: raHttp.httpStatus,
          status: "unavailable",
          note: raHttp.note ?? `doiRA HTTP ${raHttp.httpStatus}`,
        });
      }

      const isNonCrossrefRa = registrationAgency !== null && registrationAgency.toLowerCase() !== "crossref";

      // 查 Crossref（Crossref 或未知注册机构时优先查；非 Crossref 也可尝试但明确不把 404 当不存在）
      if (!isNonCrossrefRa) {
        const crUrl = `https://api.crossref.org/works/${encodeURIComponent(normalizedDoi)}?mailto=${encodeURIComponent(mailto)}`;
        const crHttp = await this.fetchWithDiscipline("crossref", crUrl, { "User-Agent": ua }, timeoutMs, command.maxRetries ?? 1);
        if (crHttp.response?.status === 200) {
          try {
            const payload = await crHttp.response.json() as { message?: Record<string, unknown> };
            const msg = payload?.message;
            if (!msg || typeof msg !== "object") throw new Error("Missing message object");
            const candidate = crossrefItemToCandidate(msg, "crossref", includeRaw);
            candidates.push(candidate);
            checkedSources.push({ source: "crossref", endpoint: crUrl, httpStatus: 200, status: "matched" });
            return {
              outcome: "resolved",
              normalizedIdentifiers: baseIdentifiers,
              registrationAgency: registrationAgency ?? "Crossref",
              handleExists: true,
              cslTitle: candidate.title,
              matchBasis: "doi_exact",
              checkedSources,
              candidates,
              note: "Resolved via Crossref authoritative DOI record.",
            };
          } catch (error) {
            checkedSources.push({
              source: "crossref",
              endpoint: crUrl,
              httpStatus: 200,
              status: "unavailable",
              note: `Malformed Crossref JSON: ${error instanceof Error ? error.message : String(error)}`,
            });
          }
        } else if (crHttp.response?.status === 404) {
          checkedSources.push({
            source: "crossref",
            endpoint: crUrl,
            httpStatus: 404,
            status: "miss",
            note: "Not present in Crossref index (miss does not prove non-existence).",
          });
        } else {
          checkedSources.push({
            source: "crossref",
            endpoint: crUrl,
            httpStatus: crHttp.httpStatus,
            status: "unavailable",
            note: crHttp.note ?? `Crossref HTTP ${crHttp.httpStatus}`,
          });
        }
      }

      // 非 Crossref（如 CNKI / ISTIC / DataCite）或 Crossref 未命中时：查 Handle 存在性与 CSL 内容协商
      const handleUrl = `https://doi.org/api/handles/${encodeURIComponent(normalizedDoi)}`;
      const handleHttp = await this.fetchWithDiscipline("doi-handle", handleUrl, { "User-Agent": ua }, timeoutMs, 0);
      if (handleHttp.response?.status === 200) {
        try {
          const payload = await handleHttp.response.json() as { responseCode?: number };
          handleExists = payload?.responseCode === 1;
          checkedSources.push({
            source: "doi-handle",
            endpoint: handleUrl,
            httpStatus: 200,
            status: handleExists ? "matched" : "miss",
            note: `Handle responseCode=${String(payload?.responseCode)}`,
          });
        } catch {
          checkedSources.push({
            source: "doi-handle",
            endpoint: handleUrl,
            httpStatus: 200,
            status: "unavailable",
            note: "Malformed Handle API JSON",
          });
        }
      } else if (handleHttp.response?.status === 404) {
        handleExists = false;
        checkedSources.push({
          source: "doi-handle",
          endpoint: handleUrl,
          httpStatus: 404,
          status: "miss",
        });
      } else {
        checkedSources.push({
          source: "doi-handle",
          endpoint: handleUrl,
          httpStatus: handleHttp.httpStatus,
          status: "unavailable",
          note: handleHttp.note ?? `Handle HTTP ${handleHttp.httpStatus}`,
        });
      }

      const cslUrl = `https://doi.org/${encodeURIComponent(normalizedDoi)}`;
      const cslHttp = await this.fetchWithDiscipline(
        "doi-csl",
        cslUrl,
        { "User-Agent": ua, Accept: "application/vnd.citationstyles.csl+json" },
        timeoutMs,
        0,
      );
      if (cslHttp.response?.status === 200) {
        try {
          const payload = await cslHttp.response.json() as Record<string, unknown>;
          if (typeof payload?.title === "string" && payload.title.trim()) {
            cslTitle = payload.title.trim();
            const candidate = crossrefItemToCandidate(payload, "doi-csl", includeRaw);
            candidates.push(candidate);
            checkedSources.push({ source: "doi-csl", endpoint: cslUrl, httpStatus: 200, status: "matched" });
            return {
              outcome: "resolved",
              normalizedIdentifiers: baseIdentifiers,
              registrationAgency,
              handleExists: handleExists ?? true,
              cslTitle,
              matchBasis: "doi_csl_negotiation",
              checkedSources,
              candidates,
              note: `Resolved via DOI CSL content negotiation (RA: ${registrationAgency ?? "unknown"}).`,
            };
          }
          checkedSources.push({
            source: "doi-csl",
            endpoint: cslUrl,
            httpStatus: 200,
            status: "miss",
            note: "CSL response did not include title metadata.",
          });
        } catch {
          checkedSources.push({
            source: "doi-csl",
            endpoint: cslUrl,
            httpStatus: 200,
            status: "miss",
            note: "DOI endpoint did not return CSL JSON.",
          });
        }
      } else if (cslHttp.response?.status === 404 || cslHttp.response?.status === 406) {
        checkedSources.push({
          source: "doi-csl",
          endpoint: cslUrl,
          httpStatus: cslHttp.response.status,
          status: "miss",
        });
      } else {
        checkedSources.push({
          source: "doi-csl",
          endpoint: cslUrl,
          httpStatus: cslHttp.httpStatus,
          status: "unavailable",
          note: cslHttp.note ?? `CSL HTTP ${cslHttp.httpStatus}`,
        });
      }

      const allUnavailable = checkedSources.length > 0 && checkedSources.every(s => s.status === "unavailable");
      return {
        outcome: allUnavailable ? "unavailable" : "unresolvable",
        normalizedIdentifiers: baseIdentifiers,
        registrationAgency,
        handleExists,
        cslTitle,
        matchBasis: null,
        checkedSources,
        candidates,
        note: allUnavailable
          ? "All queried authoritative endpoints were unavailable; resolution could not be completed."
          : registrationAgency
            ? `Registration agency is ${registrationAgency}; Crossref/CSL metadata was not retrievable. Unresolvable does not mean the paper does not exist.`
            : "DOI was not matched in queried sources; unresolvable does not prove non-existence.",
      };
    }

    // 2. arXiv ID 解析
    if (parsedArxiv) {
      const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(parsedArxiv.normalized)}`;
      const http = await this.fetchWithDiscipline("arxiv", url, { "User-Agent": ua }, timeoutMs, command.maxRetries ?? 1);
      if (http.response?.status === 200) {
        try {
          const parsed = parseArxivAtomXml(await http.response.text());
          const matched = parsed.records.find(r => parseArxivId(r.arxiv_id)?.base === parsedArxiv.base);
          if (matched) {
            const candidate: ResolveCandidate = {
              source: "arxiv",
              title: typeof matched.title === "string" ? matched.title : null,
              authors: Array.isArray(matched.authors) ? matched.authors.map(String) : [],
              year: typeof matched.published === "string" ? Number(matched.published.slice(0, 4)) || null : null,
              venue: typeof matched.journal_ref === "string" ? matched.journal_ref : "arXiv",
              doi: normalizeDoi(matched.doi),
              arxivId: typeof matched.arxiv_id === "string" ? matched.arxiv_id : parsedArxiv.normalized,
              pmid: null,
              url: typeof matched.url === "string" ? matched.url : null,
              ...(includeRaw ? { raw: matched } : {}),
            };
            candidates.push(candidate);
            checkedSources.push({ source: "arxiv", endpoint: url, httpStatus: 200, status: "matched" });
            return {
              outcome: "resolved",
              normalizedIdentifiers: baseIdentifiers,
              registrationAgency: "arXiv",
              handleExists: null,
              cslTitle: candidate.title,
              matchBasis: "arxiv_id_exact",
              checkedSources,
              candidates,
              note: "Resolved via arXiv Atom API.",
            };
          }
          checkedSources.push({ source: "arxiv", endpoint: url, httpStatus: 200, status: "miss" });
          return {
            outcome: "unresolvable",
            normalizedIdentifiers: baseIdentifiers,
            registrationAgency: "arXiv",
            handleExists: null,
            cslTitle: null,
            matchBasis: null,
            checkedSources,
            candidates,
            note: "No matching arXiv record was returned; unresolvable does not prove non-existence.",
          };
        } catch (error) {
          checkedSources.push({
            source: "arxiv",
            endpoint: url,
            httpStatus: 200,
            status: "unavailable",
            note: error instanceof Error ? error.message : String(error),
          });
          return {
            outcome: "unavailable",
            normalizedIdentifiers: baseIdentifiers,
            registrationAgency: "arXiv",
            handleExists: null,
            cslTitle: null,
            matchBasis: null,
            checkedSources,
            candidates,
            note: "arXiv API returned malformed XML.",
          };
        }
      }
      checkedSources.push({
        source: "arxiv",
        endpoint: url,
        httpStatus: http.httpStatus,
        status: "unavailable",
        note: http.note ?? `arXiv HTTP ${http.httpStatus}`,
      });
      return {
        outcome: "unavailable",
        normalizedIdentifiers: baseIdentifiers,
        registrationAgency: "arXiv",
        handleExists: null,
        cslTitle: null,
        matchBasis: null,
        checkedSources,
        candidates,
        note: http.note ?? "arXiv endpoint unavailable.",
      };
    }

    // 3. PMID 解析
    if (normalizedPmid) {
      const url = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=${encodeURIComponent(normalizedPmid)}&retmode=xml`;
      const http = await this.fetchWithDiscipline("pubmed", url, { "User-Agent": ua }, timeoutMs, command.maxRetries ?? 1);
      if (http.response?.status === 200) {
        try {
          const articles = parsePubMedArticlesXml(await http.response.text());
          const matched = articles.find(a => normalizePmid(a.pmid) === normalizedPmid);
          if (matched) {
            const candidate: ResolveCandidate = {
              source: "pubmed",
              title: typeof matched.title === "string" ? matched.title : null,
              authors: Array.isArray(matched.authors) ? matched.authors.map(String) : [],
              year: typeof matched.year === "number" ? matched.year : null,
              venue: typeof matched.journal === "string" ? matched.journal : null,
              doi: normalizeDoi(matched.doi),
              arxivId: null,
              pmid: normalizedPmid,
              url: typeof matched.url === "string" ? matched.url : null,
              ...(includeRaw ? { raw: matched } : {}),
            };
            candidates.push(candidate);
            checkedSources.push({ source: "pubmed", endpoint: url, httpStatus: 200, status: "matched" });
            return {
              outcome: "resolved",
              normalizedIdentifiers: baseIdentifiers,
              registrationAgency: "PubMed",
              handleExists: null,
              cslTitle: candidate.title,
              matchBasis: "pmid_exact",
              checkedSources,
              candidates,
              note: "Resolved via PubMed efetch.",
            };
          }
          checkedSources.push({ source: "pubmed", endpoint: url, httpStatus: 200, status: "miss" });
          return {
            outcome: "unresolvable",
            normalizedIdentifiers: baseIdentifiers,
            registrationAgency: "PubMed",
            handleExists: null,
            cslTitle: null,
            matchBasis: null,
            checkedSources,
            candidates,
            note: "PubMed returned no record for this PMID; unresolvable does not prove non-existence.",
          };
        } catch (error) {
          checkedSources.push({
            source: "pubmed",
            endpoint: url,
            httpStatus: 200,
            status: "unavailable",
            note: error instanceof Error ? error.message : String(error),
          });
          return {
            outcome: "unavailable",
            normalizedIdentifiers: baseIdentifiers,
            registrationAgency: "PubMed",
            handleExists: null,
            cslTitle: null,
            matchBasis: null,
            checkedSources,
            candidates,
            note: "PubMed returned malformed XML.",
          };
        }
      }
      checkedSources.push({
        source: "pubmed",
        endpoint: url,
        httpStatus: http.httpStatus,
        status: "unavailable",
        note: http.note ?? `PubMed HTTP ${http.httpStatus}`,
      });
      return {
        outcome: "unavailable",
        normalizedIdentifiers: baseIdentifiers,
        registrationAgency: "PubMed",
        handleExists: null,
        cslTitle: null,
        matchBasis: null,
        checkedSources,
        candidates,
        note: http.note ?? "PubMed endpoint unavailable.",
      };
    }

    // 4. 精确标题 + 首位作者姓氏核验（Crossref 查询 + 严格比对，不把模糊命中当 resolved）
    if (command.title && command.title.trim()) {
      const targetTitle = normalizeTitle(command.title);
      const targetSurname = extractFirstAuthorSurname(command.firstAuthor);
      const url = new URL("https://api.crossref.org/works");
      url.searchParams.set("query.title", command.title.trim());
      if (command.firstAuthor?.trim()) url.searchParams.set("query.author", command.firstAuthor.trim());
      url.searchParams.set("rows", "5");
      url.searchParams.set("mailto", mailto);
      const endpoint = url.toString();

      const http = await this.fetchWithDiscipline("crossref", endpoint, { "User-Agent": ua }, timeoutMs, command.maxRetries ?? 1);
      if (http.response?.status === 200) {
        try {
          const payload = await http.response.json() as { message?: { items?: unknown } };
          if (!Array.isArray(payload?.message?.items)) throw new Error("Missing message.items");
          const parsedCandidates = payload.message.items
            .filter((item): item is Record<string, unknown> => item !== null && typeof item === "object")
            .map(item => crossrefItemToCandidate(item, "crossref", includeRaw));
          candidates.push(...parsedCandidates);
          const exactMatch = parsedCandidates.find(candidate => {
            if (normalizeTitle(candidate.title) !== targetTitle) return false;
            if (command.year !== undefined && candidate.year !== null && candidate.year !== command.year) {
              return false;
            }
            if (targetSurname !== null) {
              const candSurname = extractFirstAuthorSurname(candidate.authors[0]);
              if (candSurname !== targetSurname) return false;
            }
            return true;
          });
          if (exactMatch) {
            checkedSources.push({ source: "crossref", endpoint, httpStatus: 200, status: "matched" });
            return {
              outcome: "resolved",
              normalizedIdentifiers: {
                ...baseIdentifiers,
                doi: exactMatch.doi ?? baseIdentifiers.doi,
              },
              registrationAgency: "Crossref",
              handleExists: exactMatch.doi ? true : null,
              cslTitle: exactMatch.title,
              matchBasis: targetSurname ? "exact_title_and_first_author_surname" : "exact_normalized_title",
              checkedSources,
              candidates: [exactMatch],
              note: "Resolved via exact normalized title match in Crossref.",
            };
          }
          // 标题截断 / 副标题省略容错（如 Crossref 仅保留主标题 "EffiCuts"）：作者/年份吻合时返回 probable 而非直接 unresolvable
          const probableMatch = parsedCandidates.find(candidate => {
            if (!isTruncatedOrSubtitleTitleMatch(command.title!, candidate.title)) return false;
            if (command.year !== undefined && candidate.year !== null && Math.abs(candidate.year - command.year) > 1) {
              return false;
            }
            if (targetSurname !== null) {
              const candSurname = extractFirstAuthorSurname(candidate.authors[0]);
              const authorMatch = candSurname === targetSurname
                || (candidate.authors[0] ?? "").toLocaleLowerCase("en-US").includes(targetSurname);
              if (!authorMatch) return false;
              return true;
            }
            return Boolean(candidate.doi);
          });
          if (probableMatch) {
            checkedSources.push({
              source: "crossref",
              endpoint,
              httpStatus: 200,
              status: "matched",
              note: `Probable match on truncated/subtitle title ("${probableMatch.title ?? ""}") with matching author/year.`,
            });
            return {
              outcome: "probable",
              normalizedIdentifiers: {
                ...baseIdentifiers,
                doi: probableMatch.doi ?? baseIdentifiers.doi,
              },
              registrationAgency: "Crossref",
              handleExists: probableMatch.doi ? true : null,
              cslTitle: probableMatch.title,
              matchBasis: targetSurname
                ? "truncated_or_subtitle_title_and_first_author"
                : "truncated_or_subtitle_title",
              checkedSources,
              candidates: [probableMatch, ...parsedCandidates.filter(c => c !== probableMatch)],
              note: `Probable match in Crossref: candidate title ("${probableMatch.title ?? ""}") appears truncated or omits subtitle, while author/year/DOI align. Verify before citing.`,
            };
          }
          checkedSources.push({
            source: "crossref",
            endpoint,
            httpStatus: 200,
            status: "miss",
            note: `Returned ${parsedCandidates.length} candidate(s), none passed exact title/author check.`,
          });
          return {
            outcome: "unresolvable",
            normalizedIdentifiers: baseIdentifiers,
            registrationAgency: null,
            handleExists: null,
            cslTitle: null,
            matchBasis: null,
            checkedSources,
            candidates: parsedCandidates,
            note: "No candidate matched exact normalized title and first author surname; unresolvable does not prove non-existence.",
          };
        } catch (error) {
          checkedSources.push({
            source: "crossref",
            endpoint,
            httpStatus: 200,
            status: "unavailable",
            note: error instanceof Error ? error.message : String(error),
          });
          return {
            outcome: "unavailable",
            normalizedIdentifiers: baseIdentifiers,
            registrationAgency: null,
            handleExists: null,
            cslTitle: null,
            matchBasis: null,
            checkedSources,
            candidates,
            note: "Crossref returned malformed JSON.",
          };
        }
      }
      checkedSources.push({
        source: "crossref",
        endpoint,
        httpStatus: http.httpStatus,
        status: "unavailable",
        note: http.note ?? `Crossref HTTP ${http.httpStatus}`,
      });
      return {
        outcome: "unavailable",
        normalizedIdentifiers: baseIdentifiers,
        registrationAgency: null,
        handleExists: null,
        cslTitle: null,
        matchBasis: null,
        checkedSources,
        candidates,
        note: http.note ?? "Crossref unavailable.",
      };
    }

    return {
      outcome: "unresolvable",
      normalizedIdentifiers: baseIdentifiers,
      registrationAgency: null,
      handleExists: null,
      cslTitle: null,
      matchBasis: null,
      checkedSources,
      candidates,
      note: "No valid DOI, PMID, arXiv ID, or title was provided for resolution.",
    };
  }
}

function crossrefItemToCandidate(
  item: Record<string, unknown>,
  source = "crossref",
  includeRaw = false,
): ResolveCandidate {
  const title = Array.isArray(item.title)
    ? (typeof item.title[0] === "string" ? item.title[0] : null)
    : (typeof item.title === "string" ? item.title : null);
  const authors = Array.isArray(item.author)
    ? item.author
      .map(entry => {
        if (!entry || typeof entry !== "object") return null;
        const a = entry as Record<string, unknown>;
        if (typeof a.name === "string" && a.name.trim()) return a.name.trim();
        const family = typeof a.family === "string" ? a.family.trim() : "";
        const given = typeof a.given === "string" ? a.given.trim() : "";
        if (given && family) return `${given} ${family}`;
        return family || given || null;
      })
      .filter((name): name is string => Boolean(name))
    : [];
  const issued = (item["published-print"] ?? item["published-online"] ?? item.issued) as { "date-parts"?: unknown[][] } | undefined;
  const rawYear = issued?.["date-parts"]?.[0]?.[0];
  const year = typeof rawYear === "number" ? rawYear : null;
  const venue = Array.isArray(item["container-title"])
    ? (typeof item["container-title"][0] === "string" ? item["container-title"][0] : null)
    : (typeof item["container-title"] === "string" ? item["container-title"] : null);
  const doi = normalizeDoi(item.DOI ?? item.doi);
  const url = typeof item.URL === "string" ? item.URL : (doi ? `https://doi.org/${doi}` : null);
  return {
    source,
    title,
    authors,
    year,
    venue,
    doi,
    arxivId: null,
    pmid: null,
    url,
    ...(includeRaw ? { raw: item } : {}),
  };
}
