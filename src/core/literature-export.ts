import {
  normalizeDoi,
  normalizePmid,
  type ExportAuthorNamePolicy,
  type ExportCitationKeyRecord,
  type ExportFormat,
  type ExportIncludeField,
  type ExportLiteratureResult,
} from "../domain/literature.js";
import { PluginError } from "../types/plugin-contract.js";

export interface ExportLiteratureOptions {
  authorNamePolicy?: ExportAuthorNamePolicy;
  preferJournalForCcr?: boolean;
  includeFields?: ExportIncludeField[];
}

const COMMON_EAST_ASIAN_SURNAMES = new Set([
  "zhang", "wang", "li", "liu", "chen", "yang", "huang", "zhao", "wu", "zhou",
  "xu", "sun", "ma", "zhu", "hu", "guo", "he", "lin", "luo", "gao", "zheng",
  "liang", "xie", "song", "tang", "han", "feng", "deng", "cao", "peng", "zeng",
  "xiao", "tian", "dong", "yuan", "pan", "yu", "jiang", "cai", "jia", "ding",
  "wei", "shen", "lu", "yao", "fang", "tan", "ren", "cui", "qiu", "hou", "shao",
  "meng", "long", "duan", "lei", "shi", "xiong", "yin", "xue", "yan", "bai",
  "mao", "qian", "hao", "kong", "wan", "du", "fan", "jin", "su", "ye", "cheng",
  "fu", "gu", "niu", "pei", "qiao", "weng", "zou", "kim", "park", "choi", "jung",
]);

const CCR_VENUE_RE = /\b(?:acm\s+sigcomm\s+)?computer\s+communication\s+review\b|\bsigcomm\s+ccr\b/i;

function asString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asAuthors(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(asString).filter((item): item is string => Boolean(item));
}

function asYear(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 1000 && value <= 9999) {
    return value;
  }
  if (typeof value === "string") {
    const match = /\b(1\d{3}|2\d{3})\b/.exec(value);
    if (match) return Number(match[1]);
  }
  return null;
}

function splitAuthorName(
  raw: string,
  policy: ExportAuthorNamePolicy = "auto",
): { family: string; given: string } {
  const cleaned = raw.trim();
  if (cleaned.includes(",")) {
    const [familyPart, ...rest] = cleaned.split(",");
    return {
      family: (familyPart ?? "").trim(),
      given: rest.join(",").trim(),
    };
  }
  // CJK 姓名（无空格，例如“林志杰”“张三”）不拆反顺序
  if (/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}·]+$/u.test(cleaned)) {
    return { family: cleaned, given: "" };
  }
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { family: cleaned, given: "" };

  if (policy === "eastern") {
    return {
      family: parts[0]!,
      given: parts.slice(1).join(" "),
    };
  }

  if (policy === "auto" && parts.length === 2) {
    const firstLower = parts[0]!.toLowerCase();
    const secondLower = parts[1]!.toLowerCase();
    const secondIsInitial = /^[a-z]\.?$/i.test(parts[1]!);
    if (
      COMMON_EAST_ASIAN_SURNAMES.has(firstLower)
      && !COMMON_EAST_ASIAN_SURNAMES.has(secondLower)
      && !secondIsInitial
    ) {
      return { family: parts[0]!, given: parts[1]! };
    }
  }

  const family = parts.at(-1)!;
  const given = parts.slice(0, -1).join(" ");
  return { family, given };
}

function escapeBibtex(value: string): string {
  return value.replace(/[{}]/g, match => `\\${match}`);
}

function makeCitationKey(
  authors: string[],
  year: number | null,
  title: string | null,
  usedKeys: Set<string>,
  authorNamePolicy: ExportAuthorNamePolicy,
): { key: string; baseKey: string; renamed: boolean } {
  const firstFamily = authors[0] ? splitAuthorName(authors[0], authorNamePolicy).family : "anon";
  const authorToken = firstFamily
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9]+/g, "")
    .toLowerCase() || "anon";
  const yearToken = year ? String(year) : "nd";
  const titleWord = (title ?? "")
    .normalize("NFKD")
    .split(/[^a-zA-Z0-9]+/)
    .find(word => word.length >= 4 && !/^(with|from|that|this|into|using|based|study)$/i.test(word))
    ?.toLowerCase() ?? "";
  const base = `${authorToken}${yearToken}${titleWord}`;
  if (!usedKeys.has(base)) {
    usedKeys.add(base);
    return { key: base, baseKey: base, renamed: false };
  }
  const alphabet = "abcdefghijklmnopqrstuvwxyz";
  for (let idx = 1; idx < 26; idx += 1) {
    const candidate = `${base}${alphabet[idx]}`;
    if (!usedKeys.has(candidate)) {
      usedKeys.add(candidate);
      return { key: candidate, baseKey: base, renamed: true };
    }
  }
  let counter = 2;
  while (usedKeys.has(`${base}_${counter}`)) counter += 1;
  const finalKey = `${base}_${counter}`;
  usedKeys.add(finalKey);
  return { key: finalKey, baseKey: base, renamed: true };
}

function bibtexEntryType(
  publicationType: string | null,
  venue: string | null,
  preferJournalForCcr: boolean,
): string {
  if (preferJournalForCcr && venue && CCR_VENUE_RE.test(venue)) return "article";
  const lower = (publicationType ?? "").toLowerCase();
  if (lower.includes("proceedings") || lower.includes("conference")) return "inproceedings";
  if (lower.includes("book-chapter") || lower.includes("chapter")) return "incollection";
  if (lower.includes("book")) return "book";
  if (lower.includes("preprint") || lower.includes("posted-content")) return "misc";
  return "article";
}

function risEntryType(
  publicationType: string | null,
  venue: string | null,
  preferJournalForCcr: boolean,
): string {
  if (preferJournalForCcr && venue && CCR_VENUE_RE.test(venue)) return "JOUR";
  const lower = (publicationType ?? "").toLowerCase();
  if (lower.includes("proceedings") || lower.includes("conference")) return "CONF";
  if (lower.includes("book-chapter") || lower.includes("chapter")) return "CHAP";
  if (lower.includes("book")) return "BOOK";
  if (lower.includes("preprint")) return "GEN";
  return "JOUR";
}

function parsePageRange(pages: string | null): { start: string | null; end: string | null } {
  if (!pages) return { start: null, end: null };
  const match = /^([^\s-]+)\s*[-–—]+\s*([^\s-]+)$/.exec(pages.trim());
  if (match) return { start: match[1]!, end: match[2]! };
  return { start: pages.trim(), end: null };
}

function countExportedEntries(format: ExportFormat, content: string): number {
  if (!content.trim()) return 0;
  if (format === "bibtex") {
    return (content.match(/^@[a-zA-Z]+\{/gm) ?? []).length;
  }
  if (format === "ris") {
    return (content.match(/^ER\s{2}-/gm) ?? []).length;
  }
  if (format === "nbib") {
    return content
      .trim()
      .split(/\n{2,}/)
      .filter(block => /^(?:PMID|TI|AU)\s*-/m.test(block)).length;
  }
  // enw
  return (content.match(/^%0\s+/gm) ?? []).length;
}

export function exportLiteratureRecords(
  records: Record<string, unknown>[],
  format: ExportFormat,
  options: ExportLiteratureOptions = {},
): Omit<ExportLiteratureResult, "outputPath"> {
  const authorNamePolicy: ExportAuthorNamePolicy = options.authorNamePolicy ?? "auto";
  const preferJournalForCcr = options.preferJournalForCcr ?? false;
  const includeSet = options.includeFields
    ? new Set<ExportIncludeField>(options.includeFields)
    : null;
  const includeAbstract = includeSet ? includeSet.has("abstract") : true;
  const includeKeywords = includeSet ? includeSet.has("keywords") : format !== "bibtex";
  const includeFile = includeSet ? includeSet.has("file") : false;

  const warnings: Array<{ recordIndex: number; field: string; reason: string }> = [];
  const citationKeys: ExportCitationKeyRecord[] = [];
  const blocks: string[] = [];
  const usedKeys = new Set<string>();

  records.forEach((record, index) => {
    const title = asString(record.title);
    const authors = asAuthors(record.authors);
    const year = asYear(record.year);
    const venue = asString(record.venue ?? record.journal);
    const volume = asString(record.volume);
    const issue = asString(record.issue);
    const pages = asString(record.pages);
    const doi = normalizeDoi(record.doi);
    const pmid = normalizePmid(record.pubmed_id ?? record.pmid);
    const pmcid = asString(record.pmcid);
    const arxivId = asString(record.arxiv_id ?? record.arxivId);
    const url = asString(record.url);
    const abstractText = asString(record.abstract);
    const localPdfPath = asString(record.local_pdf_path ?? record.localPdfPath);
    const publicationType = asString(record.publication_type ?? record.publicationType);
    const keywords = Array.isArray(record.keywords)
      ? record.keywords.map(asString).filter((k): k is string => Boolean(k))
      : [];

    if (!title) warnings.push({ recordIndex: index, field: "title", reason: "missing" });
    if (authors.length === 0) warnings.push({ recordIndex: index, field: "authors", reason: "missing" });
    if (year === null) warnings.push({ recordIndex: index, field: "year", reason: "missing" });

    if (format === "bibtex") {
      const type = bibtexEntryType(publicationType, venue, preferJournalForCcr);
      const keyInfo = makeCitationKey(authors, year, title, usedKeys, authorNamePolicy);
      citationKeys.push({ recordIndex: index, ...keyInfo });
      const lines: string[] = [`@${type}{${keyInfo.key},`];
      if (title) lines.push(`  title = {${escapeBibtex(title)}},`);
      if (authors.length > 0) {
        const formattedAuthors = authors.map(author => {
          const { family, given } = splitAuthorName(author, authorNamePolicy);
          return given ? `${family}, ${given}` : family;
        });
        lines.push(`  author = {${escapeBibtex(formattedAuthors.join(" and "))}},`);
      }
      if (venue) {
        const venueField = type === "inproceedings" ? "booktitle" : "journal";
        lines.push(`  ${venueField} = {${escapeBibtex(venue)}},`);
      }
      if (year !== null) lines.push(`  year = {${year}},`);
      if (volume) lines.push(`  volume = {${escapeBibtex(volume)}},`);
      if (issue) lines.push(`  number = {${escapeBibtex(issue)}},`);
      if (pages) lines.push(`  pages = {${escapeBibtex(pages)}},`);
      if (doi) lines.push(`  doi = {${doi}},`);
      if (arxivId) lines.push(`  eprint = {${arxivId}},`, `  archivePrefix = {arXiv},`);
      if (pmid) lines.push(`  pmid = {${pmid}},`);
      if (url) lines.push(`  url = {${url}},`);
      if (includeAbstract && abstractText) lines.push(`  abstract = {${escapeBibtex(abstractText)}},`);
      if (includeKeywords && keywords.length > 0) lines.push(`  keywords = {${escapeBibtex(keywords.join(", "))}},`);
      if (includeFile && localPdfPath) lines.push(`  file = {${escapeBibtex(localPdfPath)}},`);
      lines.push("}");
      blocks.push(lines.join("\n"));
      return;
    }

    if (format === "ris") {
      const lines: string[] = [`TY  - ${risEntryType(publicationType, venue, preferJournalForCcr)}`];
      if (title) lines.push(`TI  - ${title}`);
      for (const author of authors) {
        const { family, given } = splitAuthorName(author, authorNamePolicy);
        lines.push(`AU  - ${given ? `${family}, ${given}` : family}`);
      }
      if (year !== null) lines.push(`PY  - ${year}`);
      if (venue) lines.push(`JO  - ${venue}`);
      if (volume) lines.push(`VL  - ${volume}`);
      if (issue) lines.push(`IS  - ${issue}`);
      const range = parsePageRange(pages);
      if (range.start) lines.push(`SP  - ${range.start}`);
      if (range.end) lines.push(`EP  - ${range.end}`);
      if (doi) lines.push(`DO  - ${doi}`);
      if (url) lines.push(`UR  - ${url}`);
      if (includeAbstract && abstractText) lines.push(`AB  - ${abstractText}`);
      if (includeKeywords) {
        for (const kw of keywords) lines.push(`KW  - ${kw}`);
      }
      if (includeFile && localPdfPath) lines.push(`L1  - ${localPdfPath}`);
      lines.push("ER  - ");
      blocks.push(lines.join("\n"));
      return;
    }

    if (format === "nbib") {
      const lines: string[] = [];
      if (pmid) {
        lines.push(`PMID- ${pmid}`);
      } else {
        warnings.push({ recordIndex: index, field: "pmid", reason: "missing" });
        // Omit absent identifiers. A placeholder is not a PubMed identifier.
      }
      lines.push(`TI  - ${title ?? "Untitled"}`);
      for (const author of authors) {
        const { family, given } = splitAuthorName(author, authorNamePolicy);
        lines.push(`FAU - ${given ? `${family}, ${given}` : family}`);
        lines.push(`AU  - ${given ? `${family} ${given.split(/\s+/).map(p => p[0] ?? "").join("")}` : family}`);
      }
      if (venue) lines.push(`JT  - ${venue}`);
      if (year !== null) lines.push(`DP  - ${year}`);
      if (volume) lines.push(`VI  - ${volume}`);
      if (issue) lines.push(`IP  - ${issue}`);
      if (pages) lines.push(`PG  - ${pages}`);
      if (doi) lines.push(`LID - ${doi} [doi]`);
      if (pmcid) lines.push(`PMC - ${pmcid}`);
      if (includeAbstract && abstractText) lines.push(`AB  - ${abstractText}`);
      blocks.push(lines.join("\n"));
      return;
    }

    // enw (EndNote Tagged)
    const lowerType = (publicationType ?? "").toLowerCase();
    const enwType = (preferJournalForCcr && venue && CCR_VENUE_RE.test(venue))
      ? "Journal Article"
      : lowerType.includes("proceedings") || lowerType.includes("conference")
        ? "Conference Proceedings"
        : lowerType.includes("book")
          ? "Book"
          : "Journal Article";
    const lines: string[] = [`%0 ${enwType}`];
    if (title) lines.push(`%T ${title}`);
    for (const author of authors) {
      const { family, given } = splitAuthorName(author, authorNamePolicy);
      lines.push(`%A ${given ? `${family}, ${given}` : family}`);
    }
    if (year !== null) lines.push(`%D ${year}`);
    if (venue) lines.push(`%J ${venue}`);
    if (volume) lines.push(`%V ${volume}`);
    if (issue) lines.push(`%N ${issue}`);
    if (pages) lines.push(`%P ${pages}`);
    if (doi) lines.push(`%R ${doi}`);
    if (url) lines.push(`%U ${url}`);
    if (includeAbstract && abstractText) lines.push(`%X ${abstractText}`);
    if (includeKeywords) {
      for (const kw of keywords) lines.push(`%K ${kw}`);
    }
    if (includeFile && localPdfPath) lines.push(`%> ${localPdfPath}`);
    blocks.push(lines.join("\n"));
  });

  const content = blocks.length > 0 ? `${blocks.join("\n\n")}\n` : "";
  const inputCount = records.length;
  const outputCount = countExportedEntries(format, content);
  if (inputCount !== outputCount) {
    throw new PluginError(
      "INTERNAL_ERROR",
      `Export count mismatch for format ${format}: input=${inputCount}, output=${outputCount}`,
      { format, inputCount, outputCount },
    );
  }

  return {
    format,
    content,
    inputCount,
    outputCount,
    warnings,
    ...(format === "bibtex" ? { citationKeys } : {}),
  };
}

/** Plain-text bibliography for quick pasting. Omit missing fields, never guess publication data. */
export function formatReferences(records: Record<string, unknown>[], style: "gb7714" | "apa" | "ieee") {
  return (
    records
      .map((r, index) => {
        const field = (v: unknown) =>
          (typeof v === "number" ? String(v) : (asString(v) ?? "")).replace(/\s+/g, " ");
        const title = field(r.title);
        const authors = asAuthors(r.authors).map((a) => splitAuthorName(field(a)));
        const names = authors.map(({ family, given }) => {
          const initials = given
            .split(/\s+/)
            .filter(Boolean)
            .map((n) => n[0]!.toUpperCase() + ".")
            .join(" ");
          if (!initials) return family;
          if (style === "apa") return family + ", " + initials;
          if (style === "ieee") return initials + " " + family;
          return family.toUpperCase() + " " + initials.replace(/[. ]/g, "");
        });
        const year = asYear(r.year);
        const venue = field(r.venue ?? r.journal),
          volume = field(r.volume),
          issue = field(r.issue),
          pages = field(r.pages);
        const doi = normalizeDoi(r.doi);
        const link = doi ? "https://doi.org/" + doi : field(r.url);
        const join = (fields: unknown[]) => fields.filter(Boolean).join(", ");
        const sentence = (parts: string[]) =>
          parts
            .filter(Boolean)
            .map((v) => (/[.!?]$/.test(v) ? v : v + "."))
            .join(" ");
        const number = "[" + (index + 1) + "] ";
        const vol = volume + (issue ? "(" + issue + ")" : "");
        const last = names.at(-1);
        if (style === "apa") {
          const author = names.length > 1 ? names.slice(0, -1).join(", ") + ", & " + last : last;
          const date = "(" + (year ?? "n.d.") + ")";
          return [
            sentence([
              author ? author + " " + date : title,
              author ? title : date,
              join([venue, vol, pages]),
            ]),
            link,
          ]
            .filter(Boolean)
            .join(" ");
        }
        if (style === "ieee") {
          const author =
            names.length > 6
              ? names[0] + " et al."
              : names.length > 1
                ? names.slice(0, -1).join(", ") + (names.length > 2 ? ", and " : " and ") + last
                : last;
          const info = join([
            venue,
            volume && "vol. " + volume,
            issue && "no. " + issue,
            pages && "pp. " + pages,
            year,
            doi ? "doi: " + doi : link,
          ]);
          return number + (author ? author + ", " : "") + "“" + title + (info ? ",” " + info + "." : ".”");
        }
        const type = bibtexEntryType(asString(r.publication_type ?? r.publicationType), venue, false);
        const mark =
          type === "inproceedings"
            ? "[C]"
            : type === "book" || type === "incollection"
              ? "[M]"
              : type === "misc"
                ? "[EB/OL]"
                : venue
                  ? "[J]"
                  : "";
        const author =
          names.length > 3
            ? names.slice(0, 3).join(", ") + (/\p{Script=Han}/u.test(names[0]!) ? ", 等" : ", et al.")
            : names.join(", ");
        const info = join([venue, year, vol]);
        return (
          number +
          sentence([
            author,
            title + mark,
            info + (pages ? (info ? ": " : "") + pages : ""),
            doi ? "DOI: " + doi : link,
          ])
        );
      })
      .join("\n") + "\n"
  );
}
