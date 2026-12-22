import {
  evidenceTypeValues,
  normalizeDoi,
  normalizePmid,
  normalizeTitle,
  parseArxivId,
  type AuditDiagnostic,
  type AuditWarningSummaryItem,
  type CanonicalLiteratureRecord,
  type CitationCountSource,
  type DedupeArxivVersion,
  type DedupeFieldConflict,
  type DedupeGroup,
  type DedupeIdentifierMatch,
  type DedupeRecordsReport,
  type EvidenceType,
  type FieldSource,
  type NormalizeSource,
  type PossibleDuplicate,
  type ValidateRecordReport,
  type ValidateRecordsReport,
} from "../domain/literature.js";

const REQUIRED_KEYS = ["title", "authors", "year", "source_platforms", "fetched_at"] as const;

const STRING_FIELDS = [
  "title", "publication_date", "publication_type", "venue", "volume", "issue", "pages",
  "doi", "arxiv_id", "arxiv_base_id", "pubmed_id", "pmcid", "issn", "isbn", "cnki_url", "url", "abstract",
  "study_type", "population", "open_access_status", "license", "full_text_status", "pdf_url",
  "local_pdf_path", "download_status", "download_error", "download_source", "final_url",
  "content_type", "checked_at", "sha256", "retry_after", "download_error_code",
  "pdf_verification_status", "paper_identity_status", "data_availability", "code_url",
  "bibtex", "fetched_at",
] as const;

const STRING_ARRAY_FIELDS = [
  "authors", "orcid", "keywords", "mesh_terms", "jel_codes", "msc_codes",
  "acm_ccs", "source_platforms",
] as const;

const NONNEGATIVE_INTEGER_FIELDS = [
  "sample_size", "citation_count", "download_count", "byte_length", "http_status",
] as const;

const EVIDENCE_TYPES = new Set<string>(evidenceTypeValues);

const EVIDENCE_SENSITIVE_FIELDS = [
  "abstract", "publication_date", "publication_type", "venue", "open_access_status",
  "license", "full_text_status", "pdf_url", "download_count", "study_type",
  "sample_size", "population", "keywords", "mesh_terms", "jel_codes", "msc_codes",
  "acm_ccs", "data_availability", "code_url",
] as const;

const TRACKED_CORE_FIELDS = [
  "title", "authors", "year", "publication_date", "publication_type", "venue",
  "doi", "arxiv_id", "pubmed_id", "pmcid", "abstract", "pdf_url", "open_access_status",
] as const;

function diagnostic(code: string, field: string, message: string): AuditDiagnostic {
  return { code, field, message };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isMissing(value: unknown): boolean {
  return value === null
    || value === undefined
    || (typeof value === "string" && value.trim() === "")
    || (Array.isArray(value) && value.length === 0);
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.trim() === "") return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === "string"
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && isIsoDate(value.slice(0, 10))
    && !Number.isNaN(Date.parse(value));
}

function cleanString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseYear(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 1000 && value <= 9999) {
    return value;
  }
  if (typeof value === "string") {
    const match = /\b(1\d{3}|2\d{3})\b/.exec(value);
    if (match) return Number(match[1]);
  }
  return null;
}

function parseIsoDateFromParts(parts: unknown): string | null {
  if (!Array.isArray(parts) || parts.length === 0) return null;
  const first = Array.isArray(parts[0]) ? parts[0] : parts;
  const year = Number(first[0]);
  const month = Number(first[1]);
  const day = Number(first[2]);
  if (!Number.isInteger(year) || year < 1000 || year > 9999) return null;
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  if (!Number.isInteger(day) || day < 1 || day > 31) return null;
  const candidate = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return isIsoDate(candidate) ? candidate : null;
}

function reconstructOpenAlexAbstract(inverted: unknown): string | null {
  if (!isObject(inverted)) return null;
  const positioned: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(inverted)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (typeof pos === "number" && Number.isInteger(pos) && pos >= 0) {
        positioned.push([pos, word]);
      }
    }
  }
  if (positioned.length === 0) return null;
  positioned.sort((left, right) => left[0] - right[0]);
  return positioned.map(([, word]) => word).join(" ").trim() || null;
}

function stripXmlTags(value: string): string {
  return value.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function defaultSourceUrl(source: NormalizeSource, raw: Record<string, unknown>, ids: {
  doi: string | null;
  arxivId: string | null;
  pmid: string | null;
}): string {
  const candidates = [raw.source_url, raw.sourceUrl, raw.URL, raw.url, raw.id];
  for (const item of candidates) {
    if (isHttpUrl(item)) return item;
  }
  if (source === "crossref" && ids.doi) return `https://api.crossref.org/works/${encodeURIComponent(ids.doi)}`;
  if (source === "pubmed" && ids.pmid) return `https://pubmed.ncbi.nlm.nih.gov/${ids.pmid}/`;
  if (source === "arxiv" && ids.arxivId) return `https://arxiv.org/abs/${ids.arxivId}`;
  if (source === "openalex" && ids.doi) return `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(ids.doi)}`;
  if (source === "semanticscholar" && typeof raw.paperId === "string" && raw.paperId) {
    return `https://api.semanticscholar.org/graph/v1/paper/${encodeURIComponent(raw.paperId)}`;
  }
  if (ids.doi) return `https://doi.org/${encodeURIComponent(ids.doi)}`;
  return `https://dashbear-literature.local/source/${source}`;
}

export interface NormalizeDownloadEvidenceInput {
  errorMessage?: string | null | undefined;
  errorCategory?: import("../domain/literature-gap.js").ErrorCategory | null | undefined;
  failureKind?: string | null | undefined;
  retryAfter?: string | null | undefined;
  fullTextStatus?: string | null | undefined;
  paperIdentityStatus?: string | null | undefined;
  localPdfPath?: string | undefined;
  downloadStatus?: string | undefined;
  requestedUrl?: string | undefined;
  finalUrl?: string | null | undefined;
  httpStatus?: number | null | undefined;
  contentType?: string | null | undefined;
  bytes?: number | null | undefined;
  sha256?: string | null | undefined;
  pdfVerificationStatus?: string | undefined;
  engine?: string | undefined;
  checkedAt?: string | undefined;
}

export interface NormalizeVerifyEvidenceInput {
  outcome?: string | undefined;
  statusDetail?: string | undefined;
  pdfPath?: string | undefined;
  matchedFields?: string[] | undefined;
  checkedAt?: string | undefined;
  sourceUrl?: string | undefined;
  note?: string | undefined;
}

export interface NormalizeRecordInputItem {
  source: NormalizeSource;
  sourceUrl?: string;
  checkedAt?: string;
  evidenceType?: EvidenceType;
  record: Record<string, unknown>;
  downloadEvidence?: NormalizeDownloadEvidenceInput;
  verifyEvidence?: NormalizeVerifyEvidenceInput;
}

export interface NormalizeBatchResult {
  records: CanonicalLiteratureRecord[];
  warnings: Array<{ index: number; field: string; message: string }>;
}

export function normalizeRawRecord(
  item: NormalizeRecordInputItem,
  nowIso: string = new Date().toISOString(),
): { record: CanonicalLiteratureRecord; warnings: Array<{ field: string; message: string }> } {
  const raw = item.record;
  const source = item.source;
  const checkedAt = item.checkedAt && isIsoTimestamp(item.checkedAt) ? item.checkedAt : nowIso;
  const fetchedAt = checkedAt.slice(0, 10);
  const evidenceType: EvidenceType = item.evidenceType ?? "source_metadata";
  const warnings: Array<{ field: string; message: string }> = [];

  let title: string | null = null;
  let authors: string[] | null = null;
  let year: number | null = null;
  let publicationDate: string | null = null;
  let publicationType: string | null = null;
  let venue: string | null = null;
  let volume: string | null = null;
  let issue: string | null = null;
  let pages: string | null = null;
  let doi: string | null = null;
  let arxivId: string | null = null;
  let pmid: string | null = null;
  let pmcid: string | null = null;
  let issn: string | null = null;
  let isbn: string | null = null;
  let url: string | null = null;
  let abstractText: string | null = null;
  let openAccessStatus: string | null = null;
  let license: string | null = null;
  let pdfUrl: string | null = null;
  let keywords: string[] | null = null;
  let meshTerms: string[] | null = null;
  const citationCounts: CitationCountSource[] = [];

  if (source === "crossref") {
    title = cleanString(Array.isArray(raw.title) ? raw.title[0] : raw.title);
    if (Array.isArray(raw.author)) {
      const names = raw.author
        .map(entry => {
          if (!isObject(entry)) return null;
          if (typeof entry.name === "string" && entry.name.trim()) return entry.name.trim();
          const family = cleanString(entry.family);
          const given = cleanString(entry.given);
          if (family && given) return `${given} ${family}`;
          return family ?? given;
        })
        .filter((name): name is string => Boolean(name));
      if (names.length > 0) authors = names;
    }
    const dateObj = (isObject(raw["published-print"]) ? raw["published-print"] : undefined)
      ?? (isObject(raw["published-online"]) ? raw["published-online"] : undefined)
      ?? (isObject(raw.issued) ? raw.issued : undefined);
    if (dateObj && Array.isArray(dateObj["date-parts"])) {
      const first = dateObj["date-parts"][0];
      if (Array.isArray(first)) year = parseYear(first[0]);
      publicationDate = parseIsoDateFromParts(dateObj["date-parts"]);
    }
    publicationType = cleanString(raw.type);
    venue = cleanString(Array.isArray(raw["container-title"]) ? raw["container-title"][0] : raw["container-title"]);
    volume = cleanString(raw.volume);
    issue = cleanString(raw.issue);
    pages = cleanString(raw.page);
    doi = normalizeDoi(raw.DOI ?? raw.doi);
    issn = cleanString(Array.isArray(raw.ISSN) ? raw.ISSN[0] : raw.ISSN);
    isbn = cleanString(Array.isArray(raw.ISBN) ? raw.ISBN[0] : raw.ISBN);
    url = isHttpUrl(raw.URL) ? raw.URL : (doi ? `https://doi.org/${doi}` : null);
    if (typeof raw.abstract === "string" && raw.abstract.trim()) {
      abstractText = stripXmlTags(raw.abstract);
    }
    if (Array.isArray(raw.license) && isObject(raw.license[0])) {
      license = cleanString(raw.license[0].URL);
    }
    if (Array.isArray(raw.link)) {
      const pdfLink = raw.link.find(
        entry => isObject(entry) && typeof entry["content-type"] === "string"
          && entry["content-type"].toLowerCase().includes("pdf") && isHttpUrl(entry.URL),
      );
      if (isObject(pdfLink) && isHttpUrl(pdfLink.URL)) pdfUrl = pdfLink.URL;
    }
    if (typeof raw["is-referenced-by-count"] === "number" && Number.isSafeInteger(raw["is-referenced-by-count"]) && raw["is-referenced-by-count"] >= 0) {
      citationCounts.push({
        platform: "crossref",
        count: raw["is-referenced-by-count"],
        checked_at: checkedAt,
        source_url: item.sourceUrl && isHttpUrl(item.sourceUrl)
          ? item.sourceUrl
          : defaultSourceUrl(source, raw, { doi, arxivId, pmid }),
      });
    }
  } else if (source === "pubmed") {
    title = cleanString(raw.title ?? raw.ArticleTitle);
    if (Array.isArray(raw.authors)) {
      const names = raw.authors.map(cleanString).filter((n): n is string => Boolean(n));
      if (names.length > 0) authors = names;
    }
    year = parseYear(raw.year ?? raw.pubDate ?? raw.publicationDate);
    if (isIsoDate(raw.publication_date)) publicationDate = raw.publication_date;
    else if (isIsoDate(raw.publicationDate)) publicationDate = raw.publicationDate;
    publicationType = cleanString(raw.publicationType ?? raw.publication_type);
    venue = cleanString(raw.journal ?? raw.venue);
    volume = cleanString(raw.volume);
    issue = cleanString(raw.issue);
    pages = cleanString(raw.pages);
    pmid = normalizePmid(raw.pmid ?? raw.pubmed_id);
    pmcid = cleanString(raw.pmcid);
    doi = normalizeDoi(raw.doi);
    issn = cleanString(raw.issn);
    url = isHttpUrl(raw.url) ? raw.url : (pmid ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` : null);
    abstractText = cleanString(raw.abstract);
    const rawMesh = raw.meshTerms ?? raw.mesh_terms;
    if (Array.isArray(rawMesh)) {
      const terms = rawMesh.map(cleanString).filter((t): t is string => Boolean(t));
      if (terms.length > 0) meshTerms = terms;
    }
    if (Array.isArray(raw.keywords)) {
      const terms = raw.keywords.map(cleanString).filter((t): t is string => Boolean(t));
      if (terms.length > 0) keywords = terms;
    }
    if (pmcid) {
      openAccessStatus = "pmc";
      pdfUrl = isHttpUrl(raw.pdf_url) ? raw.pdf_url : `https://pmc.ncbi.nlm.nih.gov/articles/${pmcid}/pdf/`;
    }
  } else if (source === "arxiv") {
    title = cleanString(raw.title);
    if (Array.isArray(raw.authors)) {
      const names = raw.authors
        .map(a => (isObject(a) ? cleanString(a.name) : cleanString(a)))
        .filter((n): n is string => Boolean(n));
      if (names.length > 0) authors = names;
    }
    const published = cleanString(raw.published ?? raw.updated);
    if (published && isIsoDate(published.slice(0, 10))) {
      publicationDate = published.slice(0, 10);
      year = parseYear(publicationDate);
    } else {
      year = parseYear(raw.year ?? published);
    }
    publicationType = "preprint";
    venue = cleanString(raw.journal_ref ?? raw.journalRef) ?? "arXiv";
    const parsedArxiv = parseArxivId(raw.arxiv_id ?? raw.arxivId ?? raw.id);
    arxivId = parsedArxiv?.normalized ?? null;
    doi = normalizeDoi(raw.doi);
    url = isHttpUrl(raw.url) ? raw.url : (arxivId ? `https://arxiv.org/abs/${arxivId}` : null);
    pdfUrl = isHttpUrl(raw.pdf_url ?? raw.pdfUrl)
      ? String(raw.pdf_url ?? raw.pdfUrl)
      : (arxivId ? `https://arxiv.org/pdf/${arxivId}.pdf` : null);
    abstractText = cleanString(raw.summary ?? raw.abstract);
    openAccessStatus = "green";
    if (Array.isArray(raw.categories)) {
      const cats = raw.categories.map(cleanString).filter((c): c is string => Boolean(c));
      if (cats.length > 0) keywords = cats;
    }
  } else if (source === "openalex") {
    title = cleanString(raw.title ?? raw.display_name);
    if (Array.isArray(raw.authorships)) {
      const names = raw.authorships
        .map(entry => (isObject(entry) && isObject(entry.author) ? cleanString(entry.author.display_name) : null))
        .filter((n): n is string => Boolean(n));
      if (names.length > 0) authors = names;
    }
    year = parseYear(raw.publication_year);
    if (isIsoDate(raw.publication_date)) publicationDate = raw.publication_date;
    publicationType = cleanString(raw.type);
    const primaryLocation = isObject(raw.primary_location) ? raw.primary_location : undefined;
    const primarySource = primaryLocation && isObject(primaryLocation.source) ? primaryLocation.source : undefined;
    venue = cleanString(primarySource?.display_name);
    issn = cleanString(primarySource?.issn_l ?? (Array.isArray(primarySource?.issn) ? primarySource.issn[0] : null));
    const biblio = isObject(raw.biblio) ? raw.biblio : undefined;
    volume = cleanString(biblio?.volume);
    issue = cleanString(biblio?.issue);
    const firstPage = cleanString(biblio?.first_page);
    const lastPage = cleanString(biblio?.last_page);
    pages = firstPage && lastPage ? `${firstPage}-${lastPage}` : firstPage;
    const ids = isObject(raw.ids) ? raw.ids : {};
    doi = normalizeDoi(raw.doi ?? ids.doi);
    pmid = normalizePmid(ids.pmid);
    pmcid = cleanString(ids.pmcid);
    url = isHttpUrl(raw.id) ? raw.id : (doi ? `https://doi.org/${doi}` : null);
    abstractText = cleanString(raw.abstract) ?? reconstructOpenAlexAbstract(raw.abstract_inverted_index);
    const oa = isObject(raw.open_access) ? raw.open_access : undefined;
    openAccessStatus = cleanString(oa?.oa_status);
    const bestOa = isObject(raw.best_oa_location) ? raw.best_oa_location : undefined;
    license = cleanString(bestOa?.license ?? primaryLocation?.license);
    if (isHttpUrl(bestOa?.pdf_url)) pdfUrl = bestOa.pdf_url;
    else if (isHttpUrl(oa?.oa_url) && oa.oa_url.toLowerCase().includes("pdf")) pdfUrl = oa.oa_url;
    if (Array.isArray(raw.keywords)) {
      const terms = raw.keywords
        .map(k => (isObject(k) ? cleanString(k.display_name) : cleanString(k)))
        .filter((k): k is string => Boolean(k));
      if (terms.length > 0) keywords = terms;
    }
    if (typeof raw.cited_by_count === "number" && Number.isSafeInteger(raw.cited_by_count) && raw.cited_by_count >= 0) {
      citationCounts.push({
        platform: "openalex",
        count: raw.cited_by_count,
        checked_at: checkedAt,
        source_url: item.sourceUrl && isHttpUrl(item.sourceUrl)
          ? item.sourceUrl
          : defaultSourceUrl(source, raw, { doi, arxivId, pmid }),
      });
    }
  } else if (source === "semanticscholar") {
    title = cleanString(raw.title);
    if (Array.isArray(raw.authors)) {
      const names = raw.authors
        .map(a => (isObject(a) ? cleanString(a.name) : cleanString(a)))
        .filter((n): n is string => Boolean(n));
      if (names.length > 0) authors = names;
    }
    year = parseYear(raw.year ?? raw.publicationDate);
    if (isIsoDate(raw.publicationDate)) publicationDate = raw.publicationDate;
    publicationType = Array.isArray(raw.publicationTypes) ? cleanString(raw.publicationTypes[0]) : cleanString(raw.publicationType);
    const journal = isObject(raw.journal) ? raw.journal : undefined;
    venue = cleanString(raw.venue ?? journal?.name);
    volume = cleanString(journal?.volume);
    pages = cleanString(journal?.pages);
    const ext = isObject(raw.externalIds) ? raw.externalIds : {};
    doi = normalizeDoi(ext.DOI ?? raw.doi);
    arxivId = parseArxivId(ext.ArXiv ?? raw.arxivId)?.normalized ?? null;
    pmid = normalizePmid(ext.PubMed ?? raw.pmid);
    pmcid = cleanString(ext.PubMedCentral ?? raw.pmcid);
    url = isHttpUrl(raw.url) ? raw.url : null;
    abstractText = cleanString(raw.abstract);
    const oaPdf = isObject(raw.openAccessPdf) ? raw.openAccessPdf : undefined;
    if (isHttpUrl(oaPdf?.url)) pdfUrl = oaPdf.url;
    if (raw.isOpenAccess === true) openAccessStatus = "open";
    else if (raw.isOpenAccess === false) openAccessStatus = "closed";
    if (typeof raw.citationCount === "number" && Number.isSafeInteger(raw.citationCount) && raw.citationCount >= 0) {
      citationCounts.push({
        platform: "semanticscholar",
        count: raw.citationCount,
        checked_at: checkedAt,
        source_url: item.sourceUrl && isHttpUrl(item.sourceUrl)
          ? item.sourceUrl
          : defaultSourceUrl(source, raw, { doi, arxivId, pmid }),
      });
    }
  } else {
    // generic: preserve already-canonical fields without inventing defaults
    title = cleanString(raw.title);
    if (Array.isArray(raw.authors)) {
      const names = raw.authors.map(cleanString).filter((n): n is string => Boolean(n));
      if (names.length > 0) authors = names;
    }
    year = parseYear(raw.year);
    if (isIsoDate(raw.publication_date ?? raw.publicationDate)) {
      publicationDate = String(raw.publication_date ?? raw.publicationDate);
    }
    publicationType = cleanString(raw.publication_type ?? raw.publicationType);
    venue = cleanString(raw.venue ?? raw.journal);
    volume = cleanString(raw.volume);
    issue = cleanString(raw.issue);
    pages = cleanString(raw.pages);
    doi = normalizeDoi(raw.doi);
    arxivId = parseArxivId(raw.arxiv_id ?? raw.arxivId)?.normalized ?? null;
    pmid = normalizePmid(raw.pubmed_id ?? raw.pmid);
    pmcid = cleanString(raw.pmcid);
    issn = cleanString(raw.issn);
    isbn = cleanString(raw.isbn);
    url = isHttpUrl(raw.url) ? raw.url : null;
    abstractText = cleanString(raw.abstract);
    openAccessStatus = cleanString(raw.open_access_status ?? raw.openAccessStatus);
    license = cleanString(raw.license);
    pdfUrl = isHttpUrl(raw.pdf_url ?? raw.pdfUrl) ? String(raw.pdf_url ?? raw.pdfUrl) : null;
    if (Array.isArray(raw.keywords)) {
      const list = raw.keywords.map(cleanString).filter((k): k is string => Boolean(k));
      if (list.length > 0) keywords = list;
    }
    const rawGenericMesh = raw.mesh_terms ?? raw.meshTerms;
    if (Array.isArray(rawGenericMesh)) {
      const list = rawGenericMesh.map(cleanString).filter((k): k is string => Boolean(k));
      if (list.length > 0) meshTerms = list;
    }
    if (Array.isArray(raw.citation_counts)) {
      for (const c of raw.citation_counts) {
        if (isObject(c) && typeof c.platform === "string" && typeof c.count === "number" && isIsoTimestamp(c.checked_at) && isHttpUrl(c.source_url)) {
          citationCounts.push({
            platform: c.platform,
            count: c.count,
            checked_at: c.checked_at,
            source_url: c.source_url,
          });
        }
      }
    }
  }

  // Warn if raw identifier existed but failed normalization
  if (raw.doi !== undefined && raw.doi !== null && String(raw.doi).trim() !== "" && doi === null) {
    warnings.push({ field: "doi", message: `Raw DOI could not be normalized: ${String(raw.doi)}` });
  }
  if ((raw.arxiv_id ?? raw.arxivId) !== undefined && (raw.arxiv_id ?? raw.arxivId) !== null && arxivId === null) {
    warnings.push({ field: "arxiv_id", message: `Raw arXiv ID could not be normalized: ${String(raw.arxiv_id ?? raw.arxivId)}` });
  }

  const parsedArxivFinal = arxivId ? parseArxivId(arxivId) : null;
  const arxivBaseId = parsedArxivFinal?.base ?? null;

  const resolvedSourceUrl = item.sourceUrl && isHttpUrl(item.sourceUrl)
    ? item.sourceUrl
    : defaultSourceUrl(source, raw, { doi, arxivId, pmid });

  const canonical: CanonicalLiteratureRecord = {
    title,
    authors,
    year,
    source_platforms: [source],
    fetched_at: fetchedAt,
    publication_date: publicationDate,
    publication_type: publicationType,
    venue,
    volume,
    issue,
    pages,
    doi,
    arxiv_id: arxivId,
    arxiv_base_id: arxivBaseId,
    pubmed_id: pmid,
    pmcid,
    issn,
    isbn,
    url,
    abstract: abstractText,
    open_access_status: openAccessStatus,
    license,
    pdf_url: pdfUrl,
    keywords,
    mesh_terms: meshTerms,
    citation_counts: citationCounts.length > 0 ? citationCounts : null,
    checked_at: checkedAt,
    field_sources: {},
    missing_fields: {},
  };

  const fieldSources: Record<string, FieldSource[]> = {};
  const missingFields: Record<string, string> = {};
  const sourceEntry: FieldSource = {
    platform: source,
    source_url: resolvedSourceUrl,
    checked_at: checkedAt,
    evidence_type: evidenceType,
  };

  const fieldsForProvenance = [
    ...TRACKED_CORE_FIELDS,
    "arxiv_base_id", "volume", "issue", "pages", "issn", "isbn", "url", "license", "keywords", "mesh_terms",
  ] as const;

  for (const field of fieldsForProvenance) {
    const val = canonical[field];
    if (!isMissing(val)) {
      fieldSources[field] = [{ ...sourceEntry }];
    } else if ((TRACKED_CORE_FIELDS as readonly string[]).includes(field)) {
      missingFields[field] = `not provided by ${source} raw record`;
    }
  }

  // 自动挂接下载回执与 PDF 身份核验的字段级 field_sources 溯源
  if (item.downloadEvidence) {
    const dl = item.downloadEvidence;
    const dlCheckedAt = dl.checkedAt && isIsoTimestamp(dl.checkedAt) ? dl.checkedAt : checkedAt;
    const dlSourceUrl = isHttpUrl(dl.finalUrl)
      ? dl.finalUrl
      : isHttpUrl(dl.requestedUrl)
        ? dl.requestedUrl
        : resolvedSourceUrl;
    const dlSource: FieldSource = {
      platform: dl.engine ? `literature_download:${dl.engine}` : "literature_download",
      source_url: dlSourceUrl,
      checked_at: dlCheckedAt,
      evidence_type: "download_response",
    };
    const attachDl = (field: string, value: unknown): void => {
      if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) return;
      canonical[field] = value;
      fieldSources[field] = [...(fieldSources[field] ?? []), { ...dlSource }];
    };
    attachDl("local_pdf_path", dl.localPdfPath);
    attachDl("download_status", dl.downloadStatus);
    // 传输成功与身份核验分开记录，下载失败也要保留可追溯的响应证据。
    attachDl("download_error", dl.errorMessage);
    attachDl("download_error_code", dl.errorCategory ?? dl.failureKind);
    attachDl("retry_after", dl.retryAfter);
    attachDl("full_text_status", dl.fullTextStatus ?? dl.downloadStatus);
    attachDl("paper_identity_status", dl.paperIdentityStatus);
    attachDl("final_url", dl.finalUrl);
    attachDl("http_status", dl.httpStatus);
    attachDl("content_type", dl.contentType);
    attachDl("byte_length", dl.bytes);
    attachDl("sha256", dl.sha256);
    attachDl("pdf_verification_status", dl.pdfVerificationStatus);
    attachDl("download_source", dl.engine);
    if (dl.downloadStatus === "downloaded" && !canonical.paper_identity_status) {
      canonical.paper_identity_status = "unverified";
      fieldSources.paper_identity_status = [{ ...dlSource }];
    }
  }

  if (item.verifyEvidence) {
    const ve = item.verifyEvidence;
    const veCheckedAt = ve.checkedAt && isIsoTimestamp(ve.checkedAt) ? ve.checkedAt : checkedAt;
    const veSourceUrl = isHttpUrl(ve.sourceUrl)
      ? ve.sourceUrl
      : isHttpUrl(canonical.final_url)
        ? canonical.final_url
        : resolvedSourceUrl;
    const veNote = [
      ve.statusDetail ? `statusDetail=${ve.statusDetail}` : null,
      ve.matchedFields && ve.matchedFields.length > 0 ? `matched=${ve.matchedFields.join(",")}` : null,
      ve.note ?? null,
    ].filter(Boolean).join("; ") || undefined;
    const veSource: FieldSource = {
      platform: "literature_verify_pdf",
      source_url: veSourceUrl,
      checked_at: veCheckedAt,
      evidence_type: "pdf_text",
      ...(veNote ? { note: veNote } : {}),
    };
    if (ve.pdfPath && !canonical.local_pdf_path) {
      canonical.local_pdf_path = ve.pdfPath;
      fieldSources.local_pdf_path = [...(fieldSources.local_pdf_path ?? []), { ...veSource }];
    }
    if (ve.outcome) {
      canonical.paper_identity_status = ve.outcome;
      fieldSources.paper_identity_status = [...(fieldSources.paper_identity_status ?? []), { ...veSource }];
    }
    if (ve.outcome === "verified" || ve.outcome === "mismatch" || ve.outcome === "contradicted") {
      canonical.pdf_verification_status = canonical.pdf_verification_status ?? "valid_pdf";
      fieldSources.pdf_verification_status = [...(fieldSources.pdf_verification_status ?? []), { ...veSource }];
    }
  }

  canonical.field_sources = fieldSources;
  canonical.missing_fields = missingFields;

  return { record: canonical, warnings };
}

export function normalizeRawRecords(
  items: NormalizeRecordInputItem[],
  nowIso?: string,
): NormalizeBatchResult {
  const timestamp = nowIso ?? new Date().toISOString();
  const records: CanonicalLiteratureRecord[] = [];
  const warnings: Array<{ index: number; field: string; message: string }> = [];
  items.forEach((item, index) => {
    const normalized = normalizeRawRecord(item, timestamp);
    records.push(normalized.record);
    for (const w of normalized.warnings) {
      warnings.push({ index, field: w.field, message: w.message });
    }
  });
  return { records, warnings };
}

function addTypeErrors(record: Record<string, unknown>, errors: AuditDiagnostic[]): void {
  for (const field of STRING_FIELDS) {
    const value = record[field];
    if (value !== undefined && value !== null && typeof value !== "string") {
      errors.push(diagnostic("invalid_type", field, `${field} must be a string or null`));
    }
  }

  for (const field of STRING_ARRAY_FIELDS) {
    const value = record[field];
    if (value === undefined) continue;
    if (value === null) {
      if (field === "source_platforms") {
        errors.push(diagnostic("invalid_type", field, `${field} must be an array of strings`));
      }
      continue;
    }
    if (!Array.isArray(value)) {
      errors.push(diagnostic("invalid_type", field, `${field} must be an array of strings or null`));
      continue;
    }
    value.forEach((item, index) => {
      if (typeof item !== "string") {
        errors.push(diagnostic("invalid_type", `${field}[${index}]`, `${field}[${index}] must be a string`));
      }
    });
  }

  for (const field of NONNEGATIVE_INTEGER_FIELDS) {
    const value = record[field];
    if (value !== undefined && value !== null && (!Number.isSafeInteger(value) || (value as number) < 0)) {
      errors.push(diagnostic("invalid_type", field, `${field} must be a nonnegative integer or null`));
    }
  }

  if (
    record.year !== undefined
    && record.year !== null
    && (typeof record.year !== "number" || !Number.isInteger(record.year) || record.year < 1000 || record.year > 9999)
  ) {
    errors.push(diagnostic("invalid_year", "year", "year must be a four-digit integer or null"));
  }

  if (
    record.publication_date !== undefined
    && record.publication_date !== null
    && typeof record.publication_date === "string"
    && !isIsoDate(record.publication_date)
  ) {
    errors.push(diagnostic("invalid_date", "publication_date", "publication_date must be an ISO date (YYYY-MM-DD)"));
  }

  if (
    Object.hasOwn(record, "fetched_at")
    && (
      record.fetched_at === null
      || record.fetched_at === undefined
      || (typeof record.fetched_at === "string" && !isIsoDate(record.fetched_at))
    )
  ) {
    errors.push(diagnostic("invalid_date", "fetched_at", "fetched_at must be a nonempty ISO date (YYYY-MM-DD)"));
  }

  if (
    record.checked_at !== undefined
    && record.checked_at !== null
    && typeof record.checked_at === "string"
    && !isIsoTimestamp(record.checked_at)
  ) {
    errors.push(diagnostic("invalid_timestamp", "checked_at", "checked_at must be an ISO timestamp"));
  }

  if (record.missing_fields !== undefined && record.missing_fields !== null) {
    if (!isObject(record.missing_fields)) {
      errors.push(diagnostic("invalid_type", "missing_fields", "missing_fields must be an object or null"));
    } else {
      for (const [field, reason] of Object.entries(record.missing_fields)) {
        if (typeof reason !== "string" || reason.trim() === "") {
          errors.push(diagnostic("invalid_type", `missing_fields.${field}`, "missing field reasons must be nonempty strings"));
        }
      }
    }
  }
}

function addIdentifierErrors(record: Record<string, unknown>, errors: AuditDiagnostic[]): void {
  if (!isMissing(record.doi) && typeof record.doi === "string" && !normalizeDoi(record.doi)) {
    errors.push(diagnostic("invalid_doi", "doi", "doi must be a valid DOI or DOI URL"));
  }
  if (!isMissing(record.arxiv_id) && typeof record.arxiv_id === "string" && !parseArxivId(record.arxiv_id)) {
    errors.push(diagnostic("invalid_arxiv_id", "arxiv_id", "arxiv_id must be a modern or legacy arXiv identifier"));
  }
  if (!isMissing(record.pubmed_id) && typeof record.pubmed_id === "string" && !normalizePmid(record.pubmed_id)) {
    errors.push(diagnostic("invalid_pubmed_id", "pubmed_id", "pubmed_id must be a PMID or PubMed URL"));
  }
}

function validateCitationSources(
  record: Record<string, unknown>,
  errors: AuditDiagnostic[],
): CitationCountSource[] {
  if (record.citation_counts === undefined || record.citation_counts === null) return [];
  if (!Array.isArray(record.citation_counts)) {
    errors.push(diagnostic("invalid_type", "citation_counts", "citation_counts must be an array or null"));
    return [];
  }
  const validSources: CitationCountSource[] = [];
  record.citation_counts.forEach((source, index) => {
    const base = `citation_counts[${index}]`;
    if (!isObject(source)) {
      errors.push(diagnostic("invalid_citation_source", base, "citation source must be an object"));
      return;
    }
    let valid = true;
    if (typeof source.platform !== "string" || source.platform.trim() === "") {
      errors.push(diagnostic("invalid_citation_source", `${base}.platform`, "platform must be a nonempty string"));
      valid = false;
    }
    if (typeof source.count !== "number" || !Number.isSafeInteger(source.count) || source.count < 0) {
      errors.push(diagnostic("invalid_citation_source", `${base}.count`, "count must be a nonnegative integer"));
      valid = false;
    }
    if (!isIsoTimestamp(source.checked_at)) {
      errors.push(diagnostic("invalid_citation_source", `${base}.checked_at`, "checked_at must be an ISO timestamp"));
      valid = false;
    }
    if (!isHttpUrl(source.source_url)) {
      errors.push(diagnostic("invalid_citation_source", `${base}.source_url`, "source_url must be an HTTP(S) URL"));
      valid = false;
    }
    if (valid) {
      validSources.push({
        platform: source.platform as string,
        count: source.count as number,
        checked_at: source.checked_at as string,
        source_url: source.source_url as string,
      });
    }
  });
  return validSources;
}

function validateFieldSources(
  record: Record<string, unknown>,
  errors: AuditDiagnostic[],
): Set<string> {
  const fieldsWithValidSources = new Set<string>();
  if (record.field_sources === undefined || record.field_sources === null) return fieldsWithValidSources;
  if (!isObject(record.field_sources)) {
    errors.push(diagnostic("invalid_field_sources", "field_sources", "field_sources must be an object or null"));
    return fieldsWithValidSources;
  }
  for (const [field, sources] of Object.entries(record.field_sources)) {
    const base = `field_sources.${field}`;
    if (!Array.isArray(sources)) {
      errors.push(diagnostic("invalid_field_sources", base, `${base} must be an array`));
      continue;
    }
    let hasValidSource = false;
    sources.forEach((source, index) => {
      const sourceField = `${base}[${index}]`;
      if (!isObject(source)) {
        errors.push(diagnostic("invalid_field_source", sourceField, "field source must be an object"));
        return;
      }
      let valid = true;
      if (typeof source.platform !== "string" || source.platform.trim() === "") {
        errors.push(diagnostic("invalid_field_source", `${sourceField}.platform`, "platform must be a nonempty string"));
        valid = false;
      }
      if (!isHttpUrl(source.source_url)) {
        errors.push(diagnostic("invalid_field_source", `${sourceField}.source_url`, "source_url must be an HTTP(S) URL"));
        valid = false;
      }
      if (!isIsoTimestamp(source.checked_at)) {
        errors.push(diagnostic("invalid_field_source", `${sourceField}.checked_at`, "checked_at must be an ISO timestamp"));
        valid = false;
      }
      if (typeof source.evidence_type !== "string" || !EVIDENCE_TYPES.has(source.evidence_type)) {
        errors.push(diagnostic(
          "invalid_field_source",
          `${sourceField}.evidence_type`,
          `evidence_type must be one of ${evidenceTypeValues.join(", ")}`,
        ));
        valid = false;
      }
      if (
        source.evidence_type === "inference"
        && (typeof source.note !== "string" || source.note.trim() === "")
      ) {
        errors.push(diagnostic(
          "invalid_field_source",
          `${sourceField}.note`,
          "inference evidence requires a nonempty note explaining its basis",
        ));
        valid = false;
      } else if (source.note !== undefined && source.note !== null && typeof source.note !== "string") {
        errors.push(diagnostic("invalid_field_source", `${sourceField}.note`, "note must be a string or null"));
        valid = false;
      }
      if (valid) hasValidSource = true;
    });
    if (hasValidSource) fieldsWithValidSources.add(field);
  }
  return fieldsWithValidSources;
}

function addProvenanceWarnings(
  record: Record<string, unknown>,
  validCitationSources: CitationCountSource[],
  fieldsWithValidSources: Set<string>,
  warnings: AuditDiagnostic[],
): void {
  if (!isMissing(record.citation_count)) {
    if (validCitationSources.length === 0) {
      warnings.push(diagnostic(
        "missing_citation_provenance",
        "citation_count",
        "citation_count has no valid citation_counts source record",
      ));
    } else if (!validCitationSources.some(source => source.count === record.citation_count)) {
      warnings.push(diagnostic(
        "citation_count_not_in_sources",
        "citation_count",
        "citation_count does not match any valid citation_counts entry",
      ));
    }
  }

  for (const field of EVIDENCE_SENSITIVE_FIELDS) {
    if (!isMissing(record[field]) && !fieldsWithValidSources.has(field)) {
      warnings.push(diagnostic(
        "missing_field_provenance",
        field,
        `${field} is populated without a valid field_sources entry`,
      ));
    }
  }

  if (
    !isMissing(record.paper_identity_status)
    && record.paper_identity_status !== "unverified"
    && !fieldsWithValidSources.has("paper_identity_status")
  ) {
    warnings.push({
      code: "missing_field_provenance",
      field: "paper_identity_status",
      message: "HIGH RISK: a verified/resolved paper_identity_status requires valid field_sources provenance (attach verifyEvidence via literature_normalize).",
      severity: "high_risk",
    });
  }
}

export function validateCanonicalRecords(records: unknown[]): ValidateRecordsReport {
  const recordReports: ValidateRecordReport[] = records.map((record, index) => {
    const errors: AuditDiagnostic[] = [];
    const warnings: AuditDiagnostic[] = [];
    if (!isObject(record)) {
      errors.push(diagnostic("invalid_record", "$", "record must be an object"));
      return { index, valid: false, errors, warnings };
    }
    for (const field of REQUIRED_KEYS) {
      if (!Object.hasOwn(record, field)) {
        errors.push(diagnostic("missing_required_key", field, `required key is missing: ${field}`));
      }
    }
    addTypeErrors(record, errors);
    addIdentifierErrors(record, errors);
    const validCitationSources = validateCitationSources(record, errors);
    const fieldsWithValidSources = validateFieldSources(record, errors);
    addProvenanceWarnings(record, validCitationSources, fieldsWithValidSources, warnings);
    return { index, valid: errors.length === 0, errors, warnings };
  });

  const summaryMap = new Map<string, AuditWarningSummaryItem>();
  const highRiskWarnings: Array<AuditDiagnostic & { index: number }> = [];
  for (const report of recordReports) {
    for (const warning of report.warnings) {
      const severity: "warning" | "high_risk" = warning.severity === "high_risk" ? "high_risk" : "warning";
      if (severity === "high_risk") {
        highRiskWarnings.push({ ...warning, index: report.index });
      }
      const key = `${warning.code}::${warning.field}`;
      const existing = summaryMap.get(key);
      if (existing) {
        existing.count += 1;
        existing.recordIndices.push(report.index);
        if (severity === "high_risk") existing.severity = "high_risk";
      } else {
        const hint = warning.field === "paper_identity_status"
          ? "高风险：请通过 literature_verify_pdf 核验，并使用 literature_normalize 的 verifyEvidence 自动写入 field_sources 溯源。"
          : warning.code === "missing_field_provenance"
            ? "建议先通过 literature_normalize（必要时附带 downloadEvidence / verifyEvidence）批量生成规范化 field_sources。"
            : undefined;
        summaryMap.set(key, {
          code: warning.code,
          field: warning.field,
          count: 1,
          recordIndices: [report.index],
          severity,
          ...(hint ? { hint } : {}),
        });
      }
    }
  }
  const warningSummary = [...summaryMap.values()].sort((left, right) => {
    if (left.severity !== right.severity) return left.severity === "high_risk" ? -1 : 1;
    if (right.count !== left.count) return right.count - left.count;
    return `${left.code}:${left.field}`.localeCompare(`${right.code}:${right.field}`);
  });

  const errorCount = recordReports.reduce((sum, item) => sum + item.errors.length, 0);
  const warningCount = recordReports.reduce((sum, item) => sum + item.warnings.length, 0);
  const invalidCount = recordReports.filter(item => !item.valid).length;
  return {
    operation: "validate",
    valid: errorCount === 0,
    exitCode: errorCount === 0 ? 0 : 1,
    records: recordReports,
    warningSummary,
    highRiskWarnings,
    summary: {
      total_records: records.length,
      valid_records: records.length - invalidCount,
      invalid_records: invalidCount,
      errors: errorCount,
      warnings: warningCount,
      high_risk_warnings: highRiskWarnings.length,
    },
  };
}

function canonicalValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalValue).join(",")}]`;
  if (isObject(value)) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalValue(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function unionArrays(left: unknown[], right: unknown[]): unknown[] {
  const output: unknown[] = [];
  const seen = new Set<string>();
  for (const value of [...left, ...right]) {
    const key = canonicalValue(value);
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(clone(value));
  }
  return output;
}

function isMergeMissing(value: unknown): boolean {
  return isMissing(value) || (isObject(value) && Object.keys(value).length === 0);
}

function mergeFieldSources(current: unknown, incoming: unknown): unknown {
  if (!isObject(incoming)) return isObject(current) ? current : clone(incoming);
  const target: Record<string, unknown> = isObject(current) ? current : {};
  for (const [field, sources] of Object.entries(incoming)) {
    if (!Object.hasOwn(target, field) || isMergeMissing(target[field])) {
      target[field] = Array.isArray(sources) ? unionArrays([], sources) : clone(sources);
    } else if (Array.isArray(target[field]) && Array.isArray(sources)) {
      target[field] = unionArrays(target[field] as unknown[], sources);
    }
  }
  return target;
}

function mergeMissingFields(current: unknown, incoming: unknown): unknown {
  if (!isObject(current)) return clone(incoming);
  if (!isObject(incoming)) return current;
  for (const [field, reason] of Object.entries(incoming)) {
    if (!Object.hasOwn(current, field) || isMergeMissing(current[field])) {
      current[field] = clone(reason);
    }
  }
  return current;
}

function mergeGroupPreview(records: Record<string, unknown>[], sourceIndices: number[]): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const sourceIndex of sourceIndices) {
    const record = records[sourceIndex]!;
    for (const [field, value] of Object.entries(record)) {
      if (field === "source_indices" || field === "arxiv_versions") continue;
      if (!Object.hasOwn(merged, field)) {
        if (field === "field_sources") {
          merged[field] = mergeFieldSources({}, value);
        } else if (field === "missing_fields") {
          merged[field] = mergeMissingFields({}, value);
        } else {
          merged[field] = Array.isArray(value) ? unionArrays([], value) : clone(value);
        }
      } else if (field === "field_sources") {
        merged[field] = mergeFieldSources(merged[field], value);
      } else if (field === "missing_fields") {
        merged[field] = mergeMissingFields(merged[field], value);
      } else if (Array.isArray(merged[field]) && Array.isArray(value)) {
        merged[field] = unionArrays(merged[field] as unknown[], value);
      } else if (isMergeMissing(merged[field]) && !isMergeMissing(value)) {
        merged[field] = Array.isArray(value) ? unionArrays([], value) : clone(value);
      }
    }
  }
  if (isObject(merged.missing_fields)) {
    for (const field of Object.keys(merged.missing_fields)) {
      if (!isMergeMissing(merged[field])) delete merged.missing_fields[field];
    }
  }
  merged.source_indices = [...sourceIndices];
  return merged;
}

function identifierKey(field: "doi" | "arxiv_id" | "pubmed_id", value: unknown): string | null {
  if (field === "doi") return normalizeDoi(value);
  if (field === "arxiv_id") return parseArxivId(value)?.base ?? null;
  if (field === "pubmed_id") return normalizePmid(value);
  return null;
}

function equivalenceKey(field: string, value: unknown): string {
  if (field === "doi" || field === "arxiv_id" || field === "pubmed_id") {
    const id = identifierKey(field, value);
    if (id !== null) return `normalized:${id}`;
  }
  return canonicalValue(value);
}

function conflictsForGroup(
  records: Record<string, unknown>[],
  sourceIndices: number[],
  groupIndex: number,
  merged: Record<string, unknown>,
): DedupeFieldConflict[] {
  const ignored = new Set(["source_indices", "arxiv_versions", "field_sources", "missing_fields"]);
  const fields: string[] = [];
  const seenFields = new Set<string>();
  for (const sourceIndex of sourceIndices) {
    for (const [field, value] of Object.entries(records[sourceIndex]!)) {
      if (ignored.has(field) || Array.isArray(value) || seenFields.has(field)) continue;
      seenFields.add(field);
      fields.push(field);
    }
  }
  const conflicts: DedupeFieldConflict[] = [];
  for (const field of fields) {
    const values: Array<{ value: unknown; source_indices: number[] }> = [];
    const byValue = new Map<string, { value: unknown; source_indices: number[] }>();
    for (const sourceIndex of sourceIndices) {
      const value = records[sourceIndex]![field];
      if (isMergeMissing(value) || Array.isArray(value)) continue;
      const key = equivalenceKey(field, value);
      const existing = byValue.get(key);
      if (existing) {
        existing.source_indices.push(sourceIndex);
      } else {
        const entry = { value: clone(value), source_indices: [sourceIndex] };
        byValue.set(key, entry);
        values.push(entry);
      }
    }
    if (values.length > 1) {
      conflicts.push({
        group_index: groupIndex,
        field,
        kept_value: clone(merged[field]),
        values,
        source_indices: values.flatMap(item => item.source_indices),
      });
    }
  }
  return conflicts;
}

function collectArxivVersions(records: Record<string, unknown>[], sourceIndices: number[]): DedupeArxivVersion[] {
  const versions: DedupeArxivVersion[] = [];
  for (const sourceIndex of sourceIndices) {
    const raw = records[sourceIndex]!.arxiv_id;
    const parsed = parseArxivId(raw);
    if (typeof raw === "string" && parsed?.version) {
      versions.push({ source_index: sourceIndex, arxiv_id: raw, version: parsed.version });
    }
  }
  return versions;
}

class DisjointSet {
  private readonly parent: number[];
  private readonly rank: number[];

  constructor(size: number) {
    this.parent = Array.from({ length: size }, (_, index) => index);
    this.rank = Array(size).fill(0);
  }

  find(index: number): number {
    if (this.parent[index] !== index) {
      this.parent[index] = this.find(this.parent[index]!);
    }
    return this.parent[index]!;
  }

  union(left: number, right: number): void {
    let leftRoot = this.find(left);
    let rightRoot = this.find(right);
    if (leftRoot === rightRoot) return;
    if (this.rank[leftRoot]! < this.rank[rightRoot]!) {
      [leftRoot, rightRoot] = [rightRoot, leftRoot];
    }
    this.parent[rightRoot] = leftRoot;
    if (this.rank[leftRoot] === this.rank[rightRoot]) {
      this.rank[leftRoot] = this.rank[leftRoot]! + 1;
    }
  }
}

export function dedupeCanonicalRecords(records: Record<string, unknown>[]): DedupeRecordsReport {
  const sets = new DisjointSet(records.length);
  const firstByIdentifier = new Map<string, number>();
  const identifierMatches = new Map<string, DedupeIdentifierMatch>();
  const identifierFields: Array<"doi" | "arxiv_id" | "pubmed_id"> = ["doi", "arxiv_id", "pubmed_id"];

  records.forEach((record, sourceIndex) => {
    for (const field of identifierFields) {
      const value = identifierKey(field, record[field]);
      if (value === null) continue;
      const key = `${field}:${value}`;
      if (!identifierMatches.has(key)) {
        identifierMatches.set(key, { identifier: field, value, source_indices: [] });
      }
      identifierMatches.get(key)!.source_indices.push(sourceIndex);
      if (firstByIdentifier.has(key)) {
        sets.union(sourceIndex, firstByIdentifier.get(key)!);
      } else {
        firstByIdentifier.set(key, sourceIndex);
      }
    }
  });

  const componentsByRoot = new Map<number, number[]>();
  records.forEach((_, index) => {
    const root = sets.find(index);
    const list = componentsByRoot.get(root);
    if (list) list.push(index);
    else componentsByRoot.set(root, [index]);
  });
  const components = [...componentsByRoot.values()].sort((left, right) => left[0]! - right[0]!);

  const groups: DedupeGroup[] = [];
  const allConflicts: DedupeFieldConflict[] = [];
  const componentIndexBySource = new Map<number, number>();

  components.forEach((sourceIndices, componentIndex) => {
    sourceIndices.forEach(sourceIndex => componentIndexBySource.set(sourceIndex, componentIndex));
    if (sourceIndices.length <= 1) return;

    const mergedPreview = mergeGroupPreview(records, sourceIndices);
    const versions = collectArxivVersions(records, sourceIndices);
    if (versions.length > 0) mergedPreview.arxiv_versions = versions;
    const sourceSet = new Set(sourceIndices);
    const matchedBy = [...identifierMatches.values()]
      .map(match => ({
        ...match,
        source_indices: match.source_indices.filter(index => sourceSet.has(index)),
      }))
      .filter(match => match.source_indices.length > 1);
    const identifiersUsed = new Set(matchedBy.map(match => match.identifier));
    const relation: DedupeGroup["relation"] = identifiersUsed.size > 1
      ? "multi_identifier"
      : identifiersUsed.has("doi")
        ? "same_doi"
        : identifiersUsed.has("arxiv_id")
          ? "same_arxiv"
          : "same_pmid";
    const primaryMatch = matchedBy.find(m => m.identifier === "doi") ?? matchedBy[0];
    const key = primaryMatch ? `${primaryMatch.identifier}:${primaryMatch.value}` : `group:${groups.length}`;
    const groupIndex = groups.length;
    const groupConflicts = conflictsForGroup(records, sourceIndices, groupIndex, mergedPreview);
    allConflicts.push(...groupConflicts);
    groups.push({
      group_index: groupIndex,
      key,
      relation,
      source_indices: [...sourceIndices],
      matched_by: matchedBy,
      arxiv_versions: versions,
      conflicts: groupConflicts,
      merged_preview: mergedPreview,
    });
  });

  const possibleDuplicates: PossibleDuplicate[] = [];
  const matchesByTitle = new Map<string, Map<number, { componentIndex: number; title: string; sourceIndices: number[] }>>();
  records.forEach((record, sourceIndex) => {
    const title = normalizeTitle(record.title);
    if (!title) return;
    if (!matchesByTitle.has(title)) matchesByTitle.set(title, new Map());
    const byComponent = matchesByTitle.get(title)!;
    const componentIndex = componentIndexBySource.get(sourceIndex)!;
    const existing = byComponent.get(componentIndex);
    if (existing) {
      existing.sourceIndices.push(sourceIndex);
    } else {
      byComponent.set(componentIndex, {
        componentIndex,
        title: String(record.title),
        sourceIndices: [sourceIndex],
      });
    }
  });

  for (const [title, byComponent] of matchesByTitle) {
    const entries = [...byComponent.values()].sort((left, right) => left.componentIndex - right.componentIndex);
    for (let left = 0; left < entries.length; left += 1) {
      for (let right = left + 1; right < entries.length; right += 1) {
        const leftEntry = entries[left]!;
        const rightEntry = entries[right]!;
        const leftHasArxiv = leftEntry.sourceIndices.some(idx => parseArxivId(records[idx]!.arxiv_id) !== null);
        const rightHasArxiv = rightEntry.sourceIndices.some(idx => parseArxivId(records[idx]!.arxiv_id) !== null);
        const leftHasDoi = leftEntry.sourceIndices.some(idx => normalizeDoi(records[idx]!.doi) !== null);
        const rightHasDoi = rightEntry.sourceIndices.some(idx => normalizeDoi(records[idx]!.doi) !== null);
        const note = (leftHasArxiv && rightHasDoi) || (rightHasArxiv && leftHasDoi)
          ? "可能为预印本与正式发表版关系，不自动合并，需人工确认"
          : "规范化标题相同但未共享同一 DOI/arXiv/PMID，仅列为候选，不自动合并";
        possibleDuplicates.push({
          reason: "normalized_title",
          normalized_title: title,
          source_indices: [[...leftEntry.sourceIndices], [...rightEntry.sourceIndices]],
          titles: [leftEntry.title, rightEntry.title],
          note,
        });
      }
    }
  }

  return {
    operation: "dedupe",
    auto_merged: 0,
    groups,
    possible_duplicates: possibleDuplicates,
    conflicts: allConflicts,
    summary: {
      input_records: records.length,
      unique_groups: components.length,
      duplicate_groups: groups.length,
      grouped_records: groups.reduce((sum, group) => sum + group.source_indices.length, 0),
      possible_duplicates: possibleDuplicates.length,
      conflicts: allConflicts.length,
    },
  };
}
